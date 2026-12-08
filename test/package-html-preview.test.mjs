import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, mkdir, writeFile, readFile, cp, symlink, rename } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { installPackage } from '../src/packages/store.mjs';
import { packageArtifactPreviewPath, startPreview } from '../src/preview.mjs';

const repo = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const html = '<!doctype html><title>locked</title><p>package html preview</p>\n';
const wireframe = '<!doctype html><title>wireframe</title><p>legacy wireframe</p>\n';
const site = '<!doctype html><title>site</title><p>legacy site</p>\n';

const rawGet = (port, urlPath, method = 'GET') => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: urlPath, method }, res => {
    const chunks = [];
    res.on('data', chunk => chunks.push(chunk));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
  });
  req.on('error', reject);
  req.end();
});

async function installHtmlPackage(root) {
  const source = path.join(root, 'source');
  await cp(path.join(repo, 'examples/team-package'), source, { recursive: true });
  const manifestPath = path.join(source, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.artifacts.push(
    { id: 'page', name: '页面', path: 'drafts/page.html', format: 'html' },
    { id: 'notes', name: '记录', path: 'review/notes.json', format: 'json' },
    { id: 'script', name: '脚本', path: 'drafts/app.js', format: 'text' },
    { id: 'odd', name: '错后缀', path: 'drafts/odd.html.txt', format: 'html' },
  );
  await writeFile(manifestPath, JSON.stringify(manifest));
  return installPackage(source, root);
}

async function writeProject(root, projectId, lock) {
  const dir = path.join(root, 'workspace', projectId);
  await mkdir(path.join(dir, 'drafts'), { recursive: true });
  await mkdir(path.join(dir, 'review'), { recursive: true });
  await mkdir(path.join(dir, 'design'), { recursive: true });
  await mkdir(path.join(dir, 'site'), { recursive: true });
  await mkdir(path.join(dir, 'context'), { recursive: true });
  await writeFile(path.join(dir, 'drafts/page.html'), html);
  await writeFile(path.join(dir, 'drafts/brief.md'), 'SECRET_MD');
  await writeFile(path.join(dir, 'drafts/app.js'), 'SECRET_JS');
  await writeFile(path.join(dir, 'drafts/odd.html.txt'), 'SECRET_ODD');
  await writeFile(path.join(dir, 'review/notes.json'), '{"secret":"SECRET_JSON"}\n');
  await writeFile(path.join(dir, 'design/wireframe.html'), wireframe);
  await writeFile(path.join(dir, 'site/index.html'), site);
  await writeFile(path.join(dir, 'context/package-lock.json'), JSON.stringify({ id: lock.id, version: lock.version, hash: lock.hash }));
  return dir;
}

test('锁定 HTML 产物的预览路径只接受安全标识', () => {
  assert.equal(packageArtifactPreviewPath('proj-1', 'page'), '/p/proj-1/artifact/page');
  assert.equal(packageArtifactPreviewPath('550e8400-e29b-41d4-a716-446655440000', 'site'), '/p/550e8400-e29b-41d4-a716-446655440000/artifact/site');
  for (const [projectId, artifactId] of [['../x', 'page'], ['proj', '../page'], ['proj', ''], ['', 'page'], ['has.dot', 'page'], ['proj', 'Page'], ['proj', 'a/b'], ['proj', '%2e%2e'], ['proj', 'constructor']]) {
    assert.throws(() => packageArtifactPreviewPath(projectId, artifactId), /预览地址无效/);
  }
});

test('模型源只公开锁定团队包里的 HTML 产物，并保留原有预览', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'package-html-preview-'));
  const outside = path.join(root, 'outside.html');
  let server;
  try {
    const lock = await installHtmlPackage(root);
    const projectId = 'proj-html';
    const dir = await writeProject(root, projectId, lock);
    await writeFile(outside, 'SECRET_OUTSIDE');
    const outsideProject = path.join(root, 'outside-project');
    await mkdir(path.join(outsideProject, 'drafts'), { recursive: true });
    await writeFile(path.join(outsideProject, 'drafts/page.html'), 'SECRET_LINKED_PROJECT');
    await symlink(outsideProject, path.join(root, 'workspace', 'linked'));
    const flow = { packages: { async get(id) { return id === projectId || id === 'linked' ? { id, package: lock } : null; } } };
    server = await startPreview({ root, assetsRoot: repo, flow, modelPort: 0, workbenchPort: 0 });
    const model = `http://127.0.0.1:${server.modelPort}`;
    const workbench = `http://127.0.0.1:${server.workbenchPort}`;
    const pageUrl = model + packageArtifactPreviewPath(projectId, 'page');

    const page = await fetch(pageUrl);
    const pageBody = await page.text();
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.match(page.headers.get('content-security-policy'), /connect-src 'none'/);
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal(pageBody, html);

    const wire = await fetch(`${model}/p/${projectId}/wireframe`);
    const sitePage = await fetch(`${model}/p/${projectId}/site`);
    assert.equal(wire.status, 200);
    assert.equal(await wire.text(), wireframe);
    assert.equal(sitePage.status, 200);
    assert.equal(await sitePage.text(), site);
    assert.equal(sitePage.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(sitePage.headers.get('content-security-policy'), page.headers.get('content-security-policy'));
    assert.equal(sitePage.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(sitePage.headers.get('cache-control'), 'no-store');
    const missingWire = await fetch(`${model}/p/missing-proj/wireframe`);
    assert.equal(missingWire.status, 404);
    assert.equal(await missingWire.text(), '文件尚未生成');

    for (const id of ['notes', 'writer', 'script', 'odd']) {
      const denied = await fetch(`${model}/p/${projectId}/artifact/${id}`);
      const body = await denied.text();
      assert.equal(denied.status, 403, id);
      assert.equal(denied.headers.get('content-type'), 'text/plain; charset=utf-8');
      assert.match(denied.headers.get('content-security-policy'), /connect-src 'none'/);
      assert.equal(body.includes('SECRET'), false);
      assert.equal(body, '不允许预览该产物');
    }
    const undeclared = await fetch(`${model}/p/${projectId}/artifact/missing`);
    assert.equal(undeclared.status, 404);
    assert.equal(await undeclared.text(), '未找到');
    const unknownProject = await fetch(`${model}/p/unknown-proj/artifact/page`);
    assert.equal(unknownProject.status, 404);

    for (const urlPath of [
      `/p/${projectId}/artifact/..`,
      `/p/${projectId}/artifact/%2e%2e`,
      `/p/%2e%2e/artifact/page`,
      `/p/${projectId}/artifact/%2e%2e%2f%2e%2e%2foutside.html`,
      `/p/${projectId}/artifact/page%2f..%2f..%2foutside.html`,
      `/p/${projectId}/artifact/`,
      `/p//artifact/page`,
      `/p/has.dot/artifact/page`,
      `/p/${projectId}/artifact/Page`,
    ]) {
      const response = await rawGet(server.modelPort, urlPath);
      assert.ok([400, 404].includes(response.status), `${urlPath} -> ${response.status}`);
      assert.equal(response.body.includes('SECRET'), false, urlPath);
      assert.equal(response.body.includes('package html preview'), false, urlPath);
    }
    const posted = await rawGet(server.modelPort, `/p/${projectId}/artifact/page`, 'POST');
    assert.equal(posted.status, 404);
    assert.equal(posted.body.includes('package html preview'), false);

    const workbenchLeak = await fetch(`${workbench}/p/${projectId}/artifact/page`);
    assert.equal(workbenchLeak.status, 404);
    assert.equal((await workbenchLeak.text()).includes('package html preview'), false);
    assert.equal((await fetch(`${workbench}/api/config`)).status, 200);

    await rm(path.join(dir, 'drafts/page.html'));
    await symlink(outside, path.join(dir, 'drafts/page.html'));
    const escaped = await fetch(pageUrl);
    const escapedBody = await escaped.text();
    assert.equal(escaped.status, 403);
    assert.equal(escapedBody.includes('SECRET_OUTSIDE'), false);
    assert.equal(escapedBody, '不允许预览该产物');

    await rm(path.join(dir, 'drafts'), { recursive: true });
    await symlink(path.join(outsideProject, 'drafts'), path.join(dir, 'drafts'));
    const escapedDir = await fetch(pageUrl);
    assert.equal(escapedDir.status, 403);
    assert.equal((await escapedDir.text()).includes('SECRET'), false);

    const linked = await fetch(`${model}/p/linked/artifact/page`);
    assert.equal(linked.status, 403);
    assert.equal((await linked.text()).includes('SECRET_LINKED_PROJECT'), false);
  } finally {
    if (server) await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('没有团队引擎时按项目锁定文件提供同一 HTML 预览', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'package-html-preview-'));
  let server;
  try {
    const lock = await installHtmlPackage(root);
    await writeProject(root, 'proj-disk', lock);
    server = await startPreview({ root, modelPort: 0, workbenchPort: 0 });
    const page = await fetch(`http://127.0.0.1:${server.modelPort}${packageArtifactPreviewPath('proj-disk', 'page')}`);
    assert.equal(page.status, 200);
    assert.equal(await page.text(), html);
    assert.match(page.headers.get('content-security-policy'), /connect-src 'none'/);
    const notes = await fetch(`http://127.0.0.1:${server.modelPort}/p/proj-disk/artifact/notes`);
    assert.equal(notes.status, 403);
    assert.equal((await notes.text()).includes('SECRET_JSON'), false);
    const wire = await fetch(`http://127.0.0.1:${server.modelPort}/p/proj-disk/wireframe`);
    assert.equal(wire.status, 200);
    assert.equal(await wire.text(), wireframe);
    await rename(path.join(root, 'workspace'), path.join(root, 'workspace-real'));
    await symlink(path.join(root, 'workspace-real'), path.join(root, 'workspace'));
    const linkedWorkspace = await fetch(`http://127.0.0.1:${server.modelPort}${packageArtifactPreviewPath('proj-disk', 'page')}`);
    assert.equal(linkedWorkspace.status, 403);
    assert.equal((await linkedWorkspace.text()).includes('package html preview'), false);
  } finally {
    if (server) await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
