import { readPdf } from '../packages/research-local.mjs';
import ExcelJS from 'exceljs';
import yauzl from 'yauzl';

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_TEXT = 4000;
const MAX_ITEMS = 3;

export async function boundedResource(stream, limit = MAX_BYTES, timeoutMs = 20000) {
  const chunks = [];
  let size = 0;
  const timer = setTimeout(() => stream.destroy(Error('附件下载超时')), timeoutMs);
  try {
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > limit) { stream.destroy(); throw Error('附件超过 8 MB，请拆分后发送'); }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally { clearTimeout(timer); }
}

function cleanCell(value) {
  if (value == null) return '';
  if (typeof value === 'object') {
    if (value.richText) return value.richText.map(x => x.text || '').join('');
    if (value.result != null) return String(value.result);
    if (value.text != null) return String(value.text);
    return '[复杂单元格]';
  }
  return String(value).replace(/[\r\n\t]+/g, ' ').slice(0, 300);
}

function checkZip(bytes) {
  return new Promise((resolve, reject) => yauzl.fromBuffer(bytes, { lazyEntries: true, autoClose: true }, (error, zip) => {
    if (error) return reject(error);
    let count = 0, expanded = 0, done = false;
    const fail = reason => { if (done) return; done = true; zip.close(); reject(Error(reason)); };
    zip.on('entry', entry => {
      if (++count > 2000 || (expanded += entry.uncompressedSize) > 32 * 1024 * 1024) return fail('Excel 解压后过大或文件项过多');
      if (entry.fileName.includes('..') || entry.fileName.startsWith('/') || entry.fileName.includes('\\')) return fail('Excel 包含非法路径');
      zip.readEntry();
    });
    zip.on('error', e => fail(`Excel 压缩包无效：${e.message}`));
    zip.on('end', () => { if (!done) { done = true; resolve(); } });
    zip.readEntry();
  }));
}

export async function extractAttachment(bytes, { name = '', type = '' } = {}) {
  const lower = name.toLowerCase();
  if (bytes.subarray(0, 5).toString() === '%PDF-' || lower.endsWith('.pdf')) {
    const result = await readPdf({ url: '飞书消息附件', startPage: 1 }, async () => ({ bytes, url: name || '飞书消息附件', fetchedAt: new Date().toISOString() }));
    return { kind: 'pdf', text: result.text.slice(0, MAX_TEXT), truncated: result.totalPages > 10 || result.text.length > MAX_TEXT };
  }
  if (lower.endsWith('.xlsx')) {
    if (bytes.subarray(0, 2).toString() !== 'PK') throw Error('Excel 文件格式无效');
    await checkZip(bytes);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes, { ignoreNodes: ['dataValidations', 'extLst', 'conditionalFormatting', 'drawing'] });
    const lines = [];
    let truncated = false;
    for (const sheet of workbook.worksheets.slice(0, 5)) {
      lines.push(`工作表：${sheet.name}`);
      let count = 0;
      sheet.eachRow((row, number) => {
        if (count >= 100 || lines.join('\n').length >= MAX_TEXT) { truncated = true; return; }
        const cells = [];
        for (let col = 1; col <= Math.min(row.cellCount, 30); col++) cells.push(cleanCell(row.getCell(col).value));
        lines.push(`${number}: ${cells.join(' | ')}`);
        count++;
      });
      if (sheet.rowCount > 100 || sheet.columnCount > 30) truncated = true;
    }
    if (workbook.worksheets.length > 5) truncated = true;
    return { kind: 'xlsx', text: lines.join('\n').slice(0, MAX_TEXT), truncated };
  }
  if (/\.(csv|txt|md)$/i.test(lower)) return { kind: 'text', text: bytes.toString('utf8').slice(0, MAX_TEXT), truncated: bytes.length > MAX_TEXT };
  if (type === 'image' || /\.(png|jpe?g|webp)$/i.test(lower)) {
    const png = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    const jpeg = bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
    const webp = bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
    if (!png && !jpeg && !webp) throw Error('图片格式无效或不支持');
    return { kind: 'image', mimeType: png ? 'image/png' : jpeg ? 'image/jpeg' : 'image/webp', bytes };
  }
  throw Error('暂不支持此附件格式；请提供 PDF、XLSX、CSV、文本或图片');
}

export async function resolveInboundAttachments({ items, messageId, role, download, describeImage }) {
  const summaries = [];
  for (const item of (items || []).slice(0, MAX_ITEMS)) {
    const summary = { type: item.type, name: item.name || null, key: item.key || null, status: 'unread' };
    try {
      if (!item.key) throw Error('消息没有附件 key');
      const bytes = await download({ messageId, key: item.key, type: item.type === 'image' ? 'image' : 'file', role });
      const parsed = await extractAttachment(bytes, item);
      if (parsed.kind === 'image') {
        const description = await describeImage?.({ bytes: parsed.bytes, mimeType: parsed.mimeType });
        if (!description) throw Error('图片已下载，但未配置可用的视觉模型；无法声称已读');
        summary.status = 'read'; summary.content = description.slice(0, 6000); summary.method = 'vision';
      } else {
        summary.status = 'read'; summary.content = parsed.text; summary.method = parsed.kind;
        if (parsed.truncated) summary.notice = '只提取了前段内容，后续内容未读取';
      }
    } catch (error) { summary.error = error.message; }
    summaries.push(summary);
  }
  if ((items || []).length > MAX_ITEMS) summaries.push({ status: 'unread', error: `单条消息最多读取 ${MAX_ITEMS} 个附件，其余未读` });
  const context = summaries.map((a, i) => a.status === 'read'
    ? `附件 ${i + 1}${a.name ? `（${a.name}）` : ''}，已读取${a.notice ? `；${a.notice}` : ''}：\n${a.content}`
    : `附件 ${i + 1}${a.name ? `（${a.name}）` : ''}未读取：${a.error}`).join('\n\n');
  return { summaries, context };
}
