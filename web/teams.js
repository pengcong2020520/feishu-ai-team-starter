import { archiveUI } from "./team-archive.mjs";
import { consumeArrival, arriveTeam } from "./team-entry.mjs";
import {
  avatar,
  dateLabel,
  safeUrl,
  documentView,
  taskRecords,
  messageRole,
} from "./team-ui.mjs";
import { messageView, readableMentions } from "./presentation.mjs";
import {
  boardColumns,
  activityText,
  statusLabels,
  teamName,
  stageName,
  finished,
  projectStatus,
  selectTeam,
  teamProjects,
  projectOwners,
  roleStates,
} from "./team-board.mjs";
const $ = (s) => document.querySelector(s);
const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};
const button = (label, fn, cls) => {
  const b = el("button", label, cls);
  b.type = "button";
  b.onclick = fn;
  return b;
};
const get = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw Error(await r.text());
  return r.json();
};
const post = async (url, data) => {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Workbench": "1" },
    body: JSON.stringify(data),
  });
  const v = await r.json();
  if (!r.ok) throw Error(v.error);
  return v;
};
let legacyArchiveProjects = [];
let data = { packages: [], projects: [] },
  all = [],
  selected = null,
  running = false,
  requestId = null,
  renderedKey = null,
  createFingerprint = null,
  creating = false;
let changeCursor = 0,
  pendingDelta = false;
function notice(text) {
  $("#notice").textContent = text;
  $("#notice").style.display = "block";
  clearTimeout(notice.timer);
  notice.timer = setTimeout(() => ($("#notice").style.display = "none"), 5000);
}
const drafts = new Map();
let arrivalTeam = consumeArrival(location.hash, (hash) =>
  history.replaceState(null, "", location.pathname + location.search + hash),
);
let cancelArrival;
function maybeArrive() {
  if (!arrivalTeam) return;
  const pack = currentTeam(),
    team = arrivalTeam;
  arrivalTeam = null;
  if (
    pack?.id === team &&
    pack.feishuReady &&
    !route().get("role") &&
    !route().get("project") &&
    !route().get("archive") &&
    !document.querySelector("dialog[open]")
  )
    cancelArrival = arriveTeam(pack);
}
const route = () => new URLSearchParams(location.hash.slice(1));
const storageKey = "feishu-workbench.current-team";
let savedTeam;
try {
  savedTeam = localStorage.getItem(storageKey);
} catch {}
let sidebarKey,
  scheduler = {},
  projectFilter = "",
  createPack = null;
function currentTeam() {
  return selectTeam(data.packages, data.projects, {
    project:
      route().get("project") || decodeURIComponent(location.hash.slice(1)),
    team: route().get("team"),
    saved: savedTeam,
  });
}
const projectsFor = (pack) => teamProjects(pack, data.projects, all);
const link = (text, href) => {
  const a = el("a", text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
};
function icon(name) {
  const paths = {
    folder: "M3 6h6l2 2h10v12H3z",
    layers: "m12 3 10 5-10 5L2 8z M2 12l10 5 10-5 M2 16l10 5 10-5",
    person: "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 21v-3c0-5 16-5 16 0v3z",
    board: "M3 4h18v16H3z M8 8v8 M15 8v5",
    file: "M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h6",
    settings:
      "M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8 M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z",
  };
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", paths[name] || paths.file);
  svg.append(path);
  return svg;
}
function line(name, text, cls = "role-line") {
  const row = el("div", null, cls);
  row.append(icon(name), el("span", text));
  row.title = text;
  return row;
}
function openProject(p) {
  closePopover();
  if (p.package)
    location.hash = new URLSearchParams({ team: p.package.id, project: p.id });
  else
    location.href = "/legacy#view=project&project=" + encodeURIComponent(p.id);
}
function showBoard(archive = false) {
  const pack = currentTeam();
  if (pack)
    location.hash = new URLSearchParams({
      team: pack.id,
      ...(archive ? { archive: "1" } : {}),
    });
}
function renderCatalog() {
  const box = $("#catalog"),
    key = JSON.stringify([data.packages, currentTeam()?.id]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren();
  for (const p of data.packages) {
    const chosen = currentTeam()?.id === p.id,
      d = button(
        "",
        () => {
          savedTeam = p.id;
          try {
            localStorage.setItem(storageKey, p.id);
          } catch {}
          projectFilter = "";
          $("#ecosystem").close();
          location.hash = new URLSearchParams({ team: p.id });
        },
        "team" + (chosen ? " selected" : ""),
      );
    d.append(
      el("strong", p.name + (chosen ? " · 当前团队" : "")),
      el("small", p.description),
      el(
        "span",
        `${p.roles.length} 位同事 · v${p.version} · ${p.feishuReady ? "飞书已连接" : "待连接飞书"}`,
      ),
    );
    box.append(d);
  }
}
function renderSidebar() {
  const pack = currentTeam();
  if (!pack) return;
  const projects = projectsFor(pack),
    key = JSON.stringify([
      pack.id,
      pack.name,
      pack.feishuReady,
      projects.map((p) => [p.id, p.name]),
      pack.hash,
      location.hash,
    ]);
  if (key === sidebarKey) return;
  sidebarKey = key;
  savedTeam = pack.id;
  try {
    localStorage.setItem(storageKey, pack.id);
  } catch {}
  const mark = el("span", null, "team-mark");
  mark.append(icon("layers"));
  const identity = el("div");
  identity.append(
    el("strong", teamName(pack)),
    el(
      "small",
      pack.name
        .split(/\s*·\s*/)
        .slice(1)
        .join(" · ")
        .replace(/TradingAgents\s*|Newtype\s*/g, "") || "AI 协作团队",
    ),
  );
  $("#current-team").replaceChildren(mark, identity);
  $("#breadcrumb").replaceChildren(
    el("span", teamName(pack)),
    el("span", "/", "muted"),
    el(
      "span",
      data.projects.find((p) => p.id === selected)?.name ||
        pack.roles.find((r) => r.id === route().get("role"))?.name ||
        (route().get("archive") ? "项目档案" : "工作看板"),
    ),
  );
  $("#board-nav").classList.toggle(
    "selected",
    !route().get("archive") &&
      !route().get("role") &&
      !data.projects.some((p) => p.id === selected),
  );
  $("#archive-nav").classList.toggle("selected", !!route().get("archive"));
  const nav = $("#project-nav");
  nav.replaceChildren();
  for (const p of projects) {
    const b = button(
      "",
      () => openProject(p),
      "nav-item" + (selected === p.id ? " selected" : ""),
    );
    b.title = p.name;
    b.append(icon("folder"), el("span", p.name));
    nav.append(b);
  }
  if (!projects.length) nav.append(el("small", "暂无项目"));
  const roleNav = $("#role-nav");
  roleNav.replaceChildren();
  if (route().get("role"))
    for (const r of pack.roles) {
      const b = button(
        "",
        () => showRole(pack, r.id),
        "nav-item" + (route().get("role") === r.id ? " selected" : ""),
      );
      b.append(avatar(r), el("span", r.name));
      roleNav.append(b);
    }
  $("#feishu-status").replaceChildren(
    el("span", null, "dot" + (pack.feishuReady ? " online" : "")),
    el("span", pack.feishuReady ? "飞书已连接" : "飞书待连接"),
  );
}
async function connect(pack) {
  const page = window.open("about:blank", "team-connect");
  try {
    const job = await post("/api/packages/connect", { packageId: pack.id });
    if (page) page.location.href = job.url;
    else notice("请点击团队中的“打开扫码页面”继续");
    await refresh();
  } catch (e) {
    page?.close();
    notice(e.message);
  }
}
function connectionPanel(pack) {
  const d = el("div", null, "connect-panel"),
    job = data.connection?.packageId === pack.id ? data.connection : null;
  d.append(
    el(
      "strong",
      pack.feishuReady ? "飞书已连接" : "连接飞书后，为每个项目创建独立工作群",
    ),
  );
  if (pack.feishuReady)
    d.append(
      el(
        "span",
        `${pack.roles.length} 位 AI 同事已就绪，Skill 按团队包自动加载。`,
        "muted",
      ),
      button("查看数字同事", () => connect(pack)),
    );
  else {
    d.append(
      el(
        "span",
        `用飞书手机版逐个扫码。本团队共 ${pack.roles.length} 个角色，已有绑定会复用。`,
        "muted",
      ),
      button(
        job && ["preparing", "scanning", "connecting"].includes(job.state)
          ? "继续扫码"
          : "扫码连接飞书",
        () => connect(pack),
        "primary",
      ),
    );
  }
  if (job) {
    d.append(
      el(
        "small",
        {
          preparing: "正在准备",
          scanning: "等待扫码",
          connecting: "正在连接机器人",
          ready: "连接完成",
          error: "连接未完成",
        }[job.state],
      ),
    );
    if (job.roles?.length)
      d.append(
        el(
          "small",
          `${job.roles.filter((r) => r.state !== "waiting").length} / ${job.roles.length} 个角色已有凭据`,
        ),
      );
    if (job.error) d.append(el("p", job.error, "error"));
    if (job.state === "scanning") d.append(link("打开扫码页面 ↗", job.url));
  }
  return d;
}
const promptDrafts = new Map();
let promptRequest = 0,
  popRole = null,
  popPinned = false,
  popTimer,
  roleSearch = "",
  roleFilter = "all",
  skillSelection = null;
function showRole(pack, id) {
  closePopover();
  location.hash = new URLSearchParams({ team: pack.id, role: id });
}
function roleChip(role, onClick) {
  const chip = onClick
    ? button("", onClick, "role-chip")
    : el("span", null, "role-chip");
  chip.append(avatar(role), el("span", role.name || "团队"));
  return chip;
}
function roleGrid(pack, p) {
  const box = el("div", null, "compact-roles");
  for (const r of roleStates(pack, p ? [p] : projectsFor(pack))) {
    const b = button("", () => showRole(pack, r.id));
    b.append(avatar(r, r.status), el("span", r.name));
    box.append(b);
  }
  return box;
}
function roleContext() {
  const pack = currentTeam(),
    id = route().get("role");
  return {
    pack,
    role: pack && roleStates(pack, projectsFor(pack)).find((r) => r.id === id),
  };
}
function closePopover() {
  clearTimeout(popTimer);
  $("#role-popover").hidden = true;
  popRole = null;
  popPinned = false;
}
function positionPopover() {
  const b = [...$("#role-dock").querySelectorAll("[data-role]")].find(
    (b) => b.dataset.role === popRole,
  );
  if (!b) return closePopover();
  const r = b.getBoundingClientRect(),
    pop = $("#role-popover"),
    dock = $("#role-dock").getBoundingClientRect();
  if (r.right < dock.left || r.left > dock.right) return closePopover();
  pop.style.left =
    Math.max(10, Math.min(innerWidth - pop.offsetWidth - 10, r.left - 70)) +
    "px";
  pop.style.bottom = innerHeight - r.top + 10 + "px";
  pop.style.setProperty(
    "--tail",
    Math.max(
      24,
      Math.min(
        pop.offsetWidth - 24,
        r.left + r.width / 2 - parseFloat(pop.style.left),
      ),
    ) + "px",
  );
}
function renderPopover() {
  if (!popRole) return;
  const pack = currentTeam(),
    r = roleStates(pack, projectsFor(pack)).find((r) => r.id === popRole);
  if (!r) return closePopover();
  const box = $("#role-popover"),
    key = JSON.stringify([pack.id, r]);
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    const head = el("div", null, "popover-head");
    head.append(
      avatar(r),
      el("strong", r.name),
      el("span", statusLabels[r.status], "badge " + r.status),
    );
    box.replaceChildren(head);
    const tasks = el("div", null, "popover-tasks");
    if (!r.tasks.length) tasks.append(el("p", "暂无进行中的任务", "muted"));
    for (const t of r.tasks) {
      const d = el("div", null, "popover-task");
      d.append(
        line("folder", t.project.name),
        line("layers", stageName(t.project)),
        el("p", activityText(t.text, t.project.definition || pack)),
        button("查看项目", () => openProject(t.project)),
      );
      tasks.append(d);
    }
    box.append(tasks);
    const actions = el("div", null, "actions");
    actions.append(
      button("角色提示词", () => {
        closePopover();
        showPrompt(pack, r.id);
      }),
      button("Skill · " + r.skills.length, () => {
        skillSelection = "";
        showRole(pack, r.id);
      }),
    );
    box.append(
      actions,
      button("查看全部任务", () => showRole(pack, r.id), "text-button"),
    );
  }
  box.hidden = false;
  positionPopover();
}
function openPopover(id, pinned = false) {
  clearTimeout(popTimer);
  popRole = id;
  popPinned = pinned;
  renderPopover();
}
function renderDock() {
  const pack = currentTeam(),
    dock = $("#role-dock");
  dock.hidden = !!(
    route().get("role") ||
    data.projects.some((p) => p.id === selected) ||
    route().get("archive")
  );
  if (dock.hidden || !pack) {
    closePopover();
    return;
  }
  const states = roleStates(pack, projectsFor(pack)),
    key = JSON.stringify(states.map((r) => [r.id, r.name, r.status]));
  if (dock.dataset.key !== key) {
    const old = dock.querySelector(".avatar-track")?.scrollLeft || 0;
    dock.dataset.key = key;
    dock.replaceChildren(el("strong", "团队成员 " + states.length));
    const track = el("div", null, "avatar-track");
    track.setAttribute("aria-label", "团队成员，左右滑动查看更多");
    for (const r of states) {
      const b = button("", () => showRole(pack, r.id), "avatar-button");
      b.dataset.role = r.id;
      b.setAttribute("aria-label", r.name + "，" + statusLabels[r.status]);
      b.title = "查看" + r.name + "的任务与 Skill";
      b.append(avatar(r, r.status), el("span", r.name));
      b.onmouseenter = () => {
        if (!popPinned) openPopover(r.id);
      };
      b.onfocus = () => openPopover(r.id);
      b.onmouseleave = () => {
        if (!popPinned) popTimer = setTimeout(closePopover, 240);
      };
      track.append(b);
    }
    track.addEventListener("scroll", () => popRole && positionPopover());
    dock.append(track);
    track.scrollLeft = old;
  }
  if (popRole) renderPopover();
}

async function showPrompt(pack, role, project) {
  if (!project && !pack.roles.some((r) => r.id === role))
    project = projectsFor(pack).find((p) =>
      p.definition?.roles.some((r) => r.id === role),
    );
  const request = ++promptRequest;
  const box = $("#source-content"),
    dialog = $("#source");
  $("#source-title").textContent = "角色提示词";
  box.replaceChildren(el("p", "正在读取…"));
  if (!dialog.open) dialog.showModal();
  try {
    const query = project
      ? { projectId: project.id, role }
      : { id: pack.id, version: pack.version, hash: pack.hash, role };
    const source = await get(
      "/api/packages/role?" + new URLSearchParams(query),
    );
    if (request !== promptRequest || !dialog.open) return;
    const key = [pack.id, project?.package.hash || pack.hash, role].join(":");
    $("#source-title").replaceChildren(
      avatar({
        ...pack.roles.find((r) => r.id === role),
        id: role,
        name: source.name,
      }),
      document.createTextNode(source.name + " · 角色提示词"),
    );
    const saved = promptDrafts.get(key);
    let editing = !!saved;
    const render = () => {
      box.replaceChildren(
        el(
          "p",
          `${teamName(pack)} · v${project?.package.version || pack.version}${project ? " · 本项目使用的版本" : ""}`,
          "muted",
        ),
      );
      const modes = el("div", null, "actions");
      const read = button("阅读", () => {
          editing = false;
          render();
        }),
        edit = button(
          "编辑",
          () => {
            editing = true;
            render();
          },
          editing ? "primary" : "",
        );
      edit.disabled = !!project;
      modes.append(read, edit);
      box.append(modes);
      const text = promptDrafts.get(key) ?? source.prompt;
      if (editing) {
        const input = el("textarea");
        input.id = "prompt-editor";
        input.setAttribute("aria-label", "角色提示词内容");
        input.value = text;
        input.rows = 15;
        const state = el(
          "small",
          text === source.prompt ? "尚未修改" : "已修改，尚未保存",
        );
        input.oninput = () => {
          promptDrafts.set(key, input.value);
          state.textContent = "已修改，尚未保存";
        };
        box.append(input, state);
        const footer = el("div", null, "editor-footer");
        footer.append(el("small", "新项目使用此修改，已有项目继续原版本。"));
        const save = button(
          "保存修改",
          async () => {
            save.disabled = true;
            try {
              const result = await post("/api/packages/prompt", {
                package: {
                  id: pack.id,
                  version: pack.version,
                  hash: pack.hash,
                },
                role,
                prompt: input.value,
              });
              promptDrafts.delete(key);
              notice(
                result.unchanged
                  ? "内容未变，无需创建版本"
                  : `已保存为 v${result.version}，新项目将使用此版本`,
              );
              dialog.close();
              renderedKey = null;
              await refresh();
            } catch (e) {
              notice(e.message);
              save.disabled = false;
            }
          },
          "primary",
        );
        footer.append(
          button("取消编辑", () => {
            promptDrafts.delete(key);
            editing = false;
            render();
          }),
          save,
        );
        box.append(footer);
      } else {
        box.append(documentView(text));
        if (project)
          box.append(
            el(
              "small",
              "历史项目保留当时版本。返回角色页可编辑当前团队提示词。",
            ),
          );
      }
    };
    render();
  } catch (e) {
    if (request === promptRequest)
      box.replaceChildren(el("p", e.message, "error"));
  }
}

async function renderSkills(pack, role, container, project) {
  if (!project && !pack.roles.some((r) => r.id === role.id))
    project = projectsFor(pack).find((p) =>
      p.definition?.roles.some((r) => r.id === role.id),
    );
  const request = crypto.randomUUID();
  container.dataset.request = request;
  container.replaceChildren(el("p", "正在读取 Skill…"));
  const query = project
    ? { projectId: project.id, role: role.id }
    : { id: pack.id, version: pack.version, hash: pack.hash, role: role.id };
  try {
    const source = await get(
      "/api/packages/role?" + new URLSearchParams(query),
    );
    if (!container.isConnected || container.dataset.request !== request) return;
    container.replaceChildren();
    const heading = el("div", null, "source-head");
    heading.append(
      el("h2", "Skill 目录"),
      button("关闭", () => {
        skillSelection = null;
        container.hidden = true;
        $("#role-page").classList.remove("with-skills");
      }),
    );
    container.append(heading);
    const search = el("input");
    search.placeholder = "搜索 Skill";
    search.setAttribute("aria-label", "搜索 Skill");
    container.append(search);
    const list = el("div"),
      content = el("div");
    container.append(list, content);
    const records = taskRecords(
      project ? [project] : projectsFor(pack),
      role.id,
    );
    const show = (skill) => {
      skillSelection = skill.id;
      const original = el("details", null, "skill-original");
      original.append(
        el("summary", "查看 Skill 原文"),
        documentView(skill.text),
      );
      content.replaceChildren(
        el("h3", "负责什么"),
        el("p", skill.description || skill.name || skill.id),
        original,
        el("h3", "调用记录"),
      );
      const uses = records.filter((h) =>
        h.skills?.some((s) => s === skill.id || s === "team:" + skill.id),
      );
      if (!uses.length) content.append(el("p", "暂无成功调用记录", "muted"));
      for (const h of uses) {
        content.append(
          button(
            `${h.name} · ${h.project.name} · ${dateLabel(h.at)}`,
            () => openTaskConversation(h),
            "skill-history",
          ),
        );
      }
    };
    const fill = () => {
      list.replaceChildren();
      for (const s of source.skills.filter((s) =>
        (s.name + " " + s.id + " " + s.description)
          .toLowerCase()
          .includes(search.value.toLowerCase()),
      )) {
        const b = button("", () => show(s), "skill-item");
        b.append(
          el("strong", s.name || s.description || s.id),
          el("small", s.id),
        );
        list.append(b);
      }
      if (!list.childNodes.length)
        list.append(el("p", "没有匹配的 Skill", "muted"));
    };
    search.oninput = fill;
    fill();
    if (source.skills.length)
      show(
        source.skills.find((s) => s.id === skillSelection) || source.skills[0],
      );
    else content.append(el("p", "此角色没有配置 Skill"));
  } catch (e) {
    if (container.dataset.request === request)
      container.replaceChildren(el("p", e.message, "error"));
  }
}
function openTaskConversation(h) {
  const state = conversationCache.get(h.project.id);
  if (state) {
    delete state.target;
    delete state.jumpIndex;
  }
  location.hash = new URLSearchParams({
    team: h.project.package.id,
    project: h.project.id,
    at: h.startedAt || h.at,
  });
}
async function taskDiscussion(h, box) {
  box.replaceChildren(el("p", "正在读取相关对话…"));
  try {
    let cursor,
      items = [];
    do {
      const query = {
        projectId: h.project.id,
        paginated: "1",
        ...(cursor != null ? { beforeIndex: cursor } : {}),
      };
      const page = await get("/api/messages?" + new URLSearchParams(query));
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (
      cursor != null &&
      box.isConnected &&
      (!items.length || items.at(-1).at >= (h.startedAt || h.at))
    );
    if (!box.isConnected) return;
    const start = Date.parse(h.startedAt || h.at) - 60000,
      end = Date.parse(h.at) + 60000;
    const rows = items
      .filter((r) => Date.parse(r.at) >= start && Date.parse(r.at) <= end)
      .sort((a, b) => a.index - b.index);
    box.replaceChildren();
    rows.forEach((row) => {
      const m = chatMessage(row, h.project, false);
      if (m) box.append(m);
    });
    if (!box.childNodes.length)
      box.append(
        el("p", "该时间段没有留存对话，请查看项目完整记录。", "muted"),
      );
  } catch (e) {
    box.replaceChildren(el("p", e.message, "error"));
  }
}
function renderRolePage() {
  const { pack, role } = roleContext(),
    box = $("#role-page");
  if (!role) {
    box.replaceChildren(el("p", "该版本没有此角色"));
    return;
  }
  const records = taskRecords(projectsFor(pack), role.id),
    key = JSON.stringify([
      role,
      records.map((h) => [h.id, h.status, h.summary]),
      pack.hash,
    ]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  const openIds = new Set(
    [...box.querySelectorAll("details[open]")].map((d) => d.dataset.task),
  );
  box.replaceChildren();
  const main = el("div", null, "role-main"),
    head = el("div", null, "profile-head"),
    identity = el("div");
  identity.append(
    el("h1", role.name),
    el("p", role.description || "查看当前任务与历史记录", "muted"),
  );
  const actions = el("div", null, "actions");
  actions.append(
    button("角色提示词", () => showPrompt(pack, role.id)),
    button("Skill · " + role.skills.length, () => {
      skills.hidden = false;
      box.classList.add("with-skills");
      void renderSkills(pack, role, skills);
    }),
  );
  head.append(avatar(role, role.status), identity, actions);
  main.append(head);
  for (const t of role.tasks) {
    const strip = el("div", null, "current-assignment");
    strip.append(
      el("strong", "当前任务"),
      el("span", t.project.name),
      el("span", stageName(t.project)),
      el("span", statusLabels[t.status], "badge " + t.status),
      button("查看项目", () => openProject(t.project)),
    );
    main.append(strip);
  }
  if (!role.tasks.length)
    main.append(
      el("p", "当前空闲 · 历史任务保留在下方", "current-assignment muted"),
    );
  const toolbar = el("div", null, "history-toolbar");
  toolbar.append(el("h2", "任务记录"));
  const search = el("input");
  search.placeholder = "搜索任务或项目";
  search.setAttribute("aria-label", "搜索任务或项目");
  search.value = roleSearch;
  const filter = el("select");
  filter.setAttribute("aria-label", "筛选任务");
  for (const [v, n] of [
    ["all", "全部"],
    ["done", "已完成"],
    ["failed", "未完成"],
  ]) {
    const o = el("option", n);
    o.value = v;
    filter.append(o);
  }
  filter.value = roleFilter;
  toolbar.append(search, filter);
  main.append(toolbar);
  const list = el("div", null, "task-list");
  main.append(list);
  const oldProjects = projectsFor(pack).filter((p) => !p.package);
  if (oldProjects.length) {
    const archive = el("details", null, "legacy-history");
    archive.append(
      el("summary", "旧网页项目记录 · " + oldProjects.length),
      el("p", "这些项目只保留阶段与对话记录，可进入原项目查看。", "muted"),
    );
    for (const old of oldProjects)
      archive.append(button(old.name, () => openProject(old), "skill-history"));
    main.append(archive);
  }
  const fill = () => {
    list.replaceChildren();
    const shown = records.filter(
      (h) =>
        (h.name + " " + h.project.name)
          .toLowerCase()
          .includes(roleSearch.toLowerCase()) &&
        (roleFilter === "all" ||
          (roleFilter === "done" ? h.status === "done" : h.status !== "done")),
    );
    for (const h of shown) {
      const d = el("details", null, "task-record");
      d.dataset.task = h.id;
      const s = el("summary");
      s.append(
        el("strong", h.project.name),
        el("span", h.name),
        el("small", dateLabel(h.at)),
        el(
          "span",
          { done: "已完成", failed: "未完成", stopped: "已停下" }[h.status] ||
            h.status,
          "badge " + (h.status === "done" ? "done" : "blocked"),
        ),
      );
      d.append(s, el("p", h.summary || "此历史任务未留存摘要。"));
      const links = el("div", null, "actions");
      links.append(
        button("查看完整对话", () => openTaskConversation(h)),
        button("本次角色提示词", () =>
          showPrompt(h.project.definition, role.id, h.project),
        ),
        button("本次 Skill", () => {
          skills.hidden = false;
          box.classList.add("with-skills");
          void renderSkills(h.project.definition, role, skills, h.project);
        }),
      );
      for (const id of h.outputs) {
        const a = h.project.artifacts?.find((a) => a.id === id);
        if (a)
          links.append(button(a.name, () => showArtifact(h.project, a.id)));
      }
      const discussion = el("div", null, "task-discussion");
      d.append(links, el("h3", "相关对话"), discussion);
      d.ontoggle = () => {
        if (d.open && !discussion.dataset.loaded) {
          discussion.dataset.loaded = "1";
          void taskDiscussion(h, discussion);
        }
      };
      d.open = openIds.has(h.id);
      list.append(d);
    }
    if (!shown.length)
      list.append(
        el(
          "p",
          records.length ? "没有匹配的任务" : "暂无已留存的执行任务",
          "empty-page",
        ),
      );
  };
  search.oninput = () => {
    roleSearch = search.value;
    fill();
  };
  filter.onchange = () => {
    roleFilter = filter.value;
    fill();
  };
  fill();
  const skills = el("aside", null, "skills-pane");
  skills.hidden = skillSelection === null;
  box.classList.toggle("with-skills", !skills.hidden);
  box.append(main, skills);
  if (!skills.hidden) void renderSkills(pack, role, skills);
}

function workflowView(pack, p) {
  const box = el("section", null, "panel workflow"),
    nodes = pack.workflow.nodes;
  box.append(
    el("h3", "协作流程"),
    el(
      "p",
      p
        ? `本项目锁定 v${p.package.version} · 当前：${p.stageName}`
        : "每个步骤由团队包定义，确认关口由项目发起人处理。",
      "muted",
    ),
  );
  const steps = el("div", null, "workflow-steps");
  for (const n of nodes) {
    const done =
        p?.completedNodes?.includes(n.id) ||
        p?.approvals?.some((a) => a.stage === n.id && a.action !== "reject") ||
        (n.type === "task" && p?.history?.some((h) => h.node === n.id)),
      current = p?.stage === n.id;
    const d = el(
      "details",
      null,
      "workflow-step" + (current ? " current" : done ? " complete" : ""),
    );
    d.open = current;
    const title = el("summary", (current ? "● " : done ? "✓ " : "○ ") + n.name);
    d.append(title);
    const role = pack.roles.find((r) => r.id === n.role);
    if (role) d.append(roleChip(role));
    else
      d.append(
        el(
          "small",
          n.type === "gate"
            ? "等待确认"
            : n.type === "done"
              ? "归档交付"
              : "团队协作",
        ),
      );
    const skills = el(
      "p",
      (n.skills || [])
        .map((id) => pack.skills.find((s) => s.id === id)?.name || id)
        .join(" · "),
      "muted",
    );
    if (n.skills?.length) d.append(skills);
    if (n.tasks) {
      const plan = p?.plan?.node === n.id ? p.plan : p?.plans?.[n.id];
      d.append(
        el("p", plan ? "本次协作计划" : "可调度任务 · 按项目范围选择", "muted"),
      );
      for (const t of plan
        ? plan.tasks.map((t) => ({
            ...n.tasks.find((x) => x.id === t.id),
            after: t.after,
          }))
        : n.tasks) {
        const completed = plan?.completed?.includes(t.id),
          running =
            p?.running?.includes(t.role) &&
            p?.activities?.[t.role]?.task === t.id;
        const row = el("div", null, "workflow-task");
        row.append(
          el("b", (completed ? "✓ " : running ? "● " : "○ ") + t.name),
          roleChip(
            pack.roles.find((r) => r.id === t.role) || {
              id: t.role,
              name: t.role,
            },
          ),
        );
        if (t.after?.length)
          row.append(
            el(
              "small",
              "依赖：" +
                t.after
                  .map((id) => n.tasks.find((x) => x.id === id)?.name || id)
                  .join("、"),
            ),
          );
        row.append(el("small", "Skill：" + (t.skills || []).join("、")));
        d.append(row);
      }
    }
    const paths = [
      n.next &&
        "完成 → " + (nodes.find((x) => x.id === n.next)?.name || n.next),
      n.reject &&
        "打回 → " + (nodes.find((x) => x.id === n.reject)?.name || n.reject),
    ].filter(Boolean);
    d.append(el("small", paths.join("；")));
    steps.append(d);
  }
  box.append(steps);
  return box;
}
function taskTitle(p) {
  const tasks = Object.values(p.activities || {}).filter(
    (a) => ["running", "queued"].includes(a.status) && p.busy,
  );
  return finished(p)
    ? p.ended
      ? "项目已结束"
      : "成果已交付"
    : p.pendingReview
      ? p.pendingReview.label
      : tasks.length === 1
        ? tasks[0].name
        : stageName(p);
}
function projectCard(p, pack) {
  const card = el("article", null, "project-card");
  card.dataset.projectId = p.id;
  const status = projectStatus(p);
  const title = button(p.name, () => openProject(p), "project-title");
  title.title = p.name;
  title.dataset.focusKey = "project-" + p.id;
  card.append(title);
  const stage = el("div", null, "card-stage");
  stage.append(el("span", taskTitle(p)));
  card.append(stage);
  const owners = el("div", null, "card-owners");
  for (const id of projectOwners(p, pack)) {
    const r = (p.definition?.roles || pack.roles).find((r) => r.id === id);
    if (r) owners.append(roleChip(r, () => showRole(pack, id)));
  }
  if (owners.childNodes.length) {
    if (owners.childNodes.length > 1) owners.classList.add("multiple");
    stage.append(owners);
  }
  const live = Object.values(p.activities || {}).filter(
      (a) => ["running", "queued"].includes(a.status) && p.busy,
    ),
    queued =
      (live.length > 0 && live.every((a) => a.status === "queued")) ||
      p.queuedForAgent;
  const activity =
    status === "active"
      ? queued
        ? "等待执行名额"
        : activityText(
            p.activity || live.map((a) => a.text).join("；"),
            p.definition || pack,
          ) || "等待流程衔接"
      : status === "blocked"
        ? p.error || "任务已暂停"
        : status === "waiting" && p.waitingFeedback
          ? "等待补充修改意见"
          : "";
  if (activity) {
    const note = el(
      "div",
      activity,
      "card-activity" + (status === "blocked" ? " error" : ""),
    );
    note.title = activity;
    card.append(note);
  }
  const actions = el("div", null, "card-actions");
  actions.append(
    button(
      ["done", "waiting"].includes(status) ? "查看交付物 ↗" : "打开项目 ↗",
      () => {
        const artifact = Array.isArray(p.artifacts)
          ? p.artifacts.find((a) => p.finalArtifacts?.includes(a.id)) ||
            p.artifacts.find((a) => a.id === "final")
          : null;
        if (artifact && p.package && ["done", "waiting"].includes(status))
          showArtifact(p, artifact.id);
        else openProject(p);
      },
      "document-link",
    ),
  );
  if (
    status === "waiting" &&
    p.package &&
    p.currentActions?.includes("confirm")
  ) {
    const b = button(
      p.pendingReview ? "审核通过" : "确认",
      async () => {
        b.disabled = true;
        await action(p, "confirm");
        if (b.isConnected) b.disabled = false;
      },
      "primary",
    );
    b.dataset.focusKey = "confirm-" + p.id;
    actions.append(b);
  }
  if (
    status === "waiting" &&
    (!p.package || p.currentActions?.includes("answer"))
  )
    actions.append(
      button(
        p.currentActions?.includes("answer") ? "回答问题" : "查看并确认",
        () => openProject(p),
        "primary",
      ),
    );
  if (status === "blocked")
    actions.append(button("处理问题", () => openProject(p), "primary"));
  card.append(actions);
  return card;
}
function renderOverview() {
  const pack = currentTeam(),
    box = $("#overview");
  const focus = document.activeElement?.dataset.focusKey;
  const scroll = box.querySelector(".board")?.scrollLeft || 0,
    columns = new Map(
      [...box.querySelectorAll(".board-column")].map((c) => [
        c.getAttribute("aria-label"),
        c.querySelector(".column-body").scrollTop,
      ]),
    );
  if (!route().get("dossier")) {
    delete box.dataset.dossierKey;
    box.replaceChildren();
  }
  if (!pack) {
    box.append(el("p", "尚未安装团队，请运行团队包安装命令。"));
    return;
  }
  const archived = !!route().get("archive"),
    projects = projectsFor(pack).map((p) =>
      archived ? legacyArchiveProjects.find((a) => a.id === p.id) || p : p,
    );
  if (archived) {
    const p = projects.find((p) => p.id === route().get("dossier"));
    if (p) {
      void archives.dossier(box, p);
    } else {
      delete box.dataset.dossierKey;
      archives.overview(box, projects, renderOverview);
    }
    return;
  }
  const toolbar = el("div", null, "board-toolbar");
  toolbar.append(el("h2", archived ? "历史项目" : "工作看板"));
  const filter = el("select");
  filter.setAttribute("aria-label", "筛选项目");
  filter.dataset.focusKey = "project-filter";
  filter.append(el("option", "所有项目"));
  filter.firstChild.value = "";
  for (const p of projects) {
    const o = el("option", p.name);
    o.value = p.id;
    filter.append(o);
  }
  if (!projects.some((p) => p.id === projectFilter)) projectFilter = "";
  filter.value = projectFilter;
  filter.onchange = () => {
    projectFilter = filter.value;
    renderOverview();
  };
  toolbar.append(filter);
  box.append(toolbar);
  const shown = projects.filter(
    (p) => !projectFilter || p.id === projectFilter,
  );
  if (archived) {
    const grid = el("div", null, "archive-grid");
    for (const p of shown.filter(finished)) grid.append(projectCard(p, pack));
    if (!grid.childNodes.length)
      grid.append(el("p", "还没有已完成的项目", "empty-page"));
    box.append(grid);
  } else {
    const board = el("div", null, "board");
    for (const column of boardColumns) {
      const col = el("section", null, "board-column");
      col.setAttribute("aria-label", column.name);
      const items = shown.filter((p) => projectStatus(p) === column.id),
        head = el("div", null, "column-head");
      head.append(
        el("span", null, "dot " + column.id),
        el("strong", column.name),
        el("span", String(items.length)),
      );
      col.append(head);
      const body = el("div", null, "column-body");
      items.forEach((p) => body.append(projectCard(p, pack)));
      if (!items.length)
        body.append(
          el(
            "div",
            {
              active: "暂无执行中的项目",
              waiting: "暂无等待确认的项目",
              blocked: "暂无需要处理的项目",
              done: "暂无已完成的项目",
            }[column.id],
            "empty-column",
          ),
        );
      col.append(body);
      board.append(col);
    }
    box.append(board);
    board.scrollLeft = scroll;
    for (const c of board.querySelectorAll(".board-column"))
      c.querySelector(".column-body").scrollTop =
        columns.get(c.getAttribute("aria-label")) || 0;
  }
  if (focus) {
    const target = [...box.querySelectorAll("[data-focus-key]")].find(
      (n) => n.dataset.focusKey === focus,
    );
    target?.focus({ preventScroll: true });
  }
}
async function action(p, action, extra = {}) {
  try {
    await post("/api/packages/action", {
      chatId: p.chatId,
      value: {
        action: "package_" + action,
        projectId: p.id,
        stage: p.stage,
        cardId: p.cardId,
      },
      ...extra,
    });
    await refresh();
    return true;
  } catch (e) {
    notice(e.message);
    return false;
  }
}
const archives = archiveUI({
  el,
  button,
  get,
  post,
  avatar,
  documentView,
  dateLabel,
  openProject,
  showArtifact,
  externalLink,
  notice,
});
let artifactRequest = 0;
const conversationCache = new Map();
function externalLink(label, url) {
  const href = safeUrl(url);
  if (!href) return el("span", label);
  const a = link(
    label.replace(/^↗\s*/, "").replace(/\s*↗$/, "") + " ↗",
    href,
  );
  a.className = "document-link";
  return a;
}
async function showArtifact(p, id) {
  const request = ++artifactRequest,
    a = p.artifacts.find((a) => a.id === id),
    dialog = $("#artifact-preview");
  $("#artifact-title").textContent = a?.name || "文稿预览";
  $("#artifact-meta").replaceChildren(el("span", p.name));
  const author = p.roles.find((r) => r.id === a?.role);
  if (author) $("#artifact-meta").append(roleChip(author));
  $("#artifact-meta").append(el("span", dateLabel(a?.updatedAt)));
  $("#artifact-body").replaceChildren(el("p", "正在读取…"));
  $("#artifact-footer").replaceChildren();
  if (!dialog.open) dialog.showModal();
  try {
    const result = await get(
      "/api/packages/artifact?" +
        new URLSearchParams({ projectId: p.id, artifactId: id }),
    );
    if (request !== artifactRequest || !dialog.open) return;
    $("#artifact-body").replaceChildren(
      documentView(result.text, result.format),
    );
    const doc = p.documents?.items.find((d) => d.artifactId === id);
    if (doc?.url && doc.shared)
      $("#artifact-footer").append(externalLink("打开飞书文档 ↗", doc.url));
    $("#artifact-footer").append(
      el("small", "文稿更新时间：" + dateLabel(result.updatedAt)),
    );
  } catch (e) {
    if (request === artifactRequest)
      $("#artifact-body").replaceChildren(el("p", e.message, "error"));
  }
}
function chatMessage(row, p, live = true) {
  const view = messageView(row);
  if (!view) return null;
  const human = view.user,
    role = messageRole(row, p),
    wrap = el("div", null, "chat-row" + (human ? " human" : ""));
  wrap.dataset.index = row.index;
  wrap.dataset.at = row.at;
  const picture = human
    ? el(
        "span",
        (row.actor || row.userName || "你").slice(0, 1),
        "human-avatar",
      )
    : avatar(role);
  const content = el("div", null, "chat-content");
  content.append(
    el(
      "small",
      (human ? row.actor || row.userName || "你" : role.name) +
        " · " +
        dateLabel(row.at),
    ),
  );
  const bubble = el("div", null, "chat-bubble");
  if (view.type === "card") {
    const c = view.card;
    bubble.append(el("strong", c.title || "项目进展"));
    for (const text of c.text || []) bubble.append(el("p", text));
    const links = el("div", null, "message-links");
    for (const l of c.links || []) {
      const artifact = p.artifacts.find(
        (a) =>
          a.id ===
          new URL(safeUrl(l.url) || location.origin).searchParams.get(
            "artifactId",
          ),
      );
      if (artifact)
        links.append(
          button(
            artifact.name + " ↗",
            () => showArtifact(p, artifact.id),
            "document-link",
          ),
        );
      else if (!/\/teams(?:#|$)/.test(l.url || ""))
        links.append(externalLink(l.label, l.url));
    }
    if (links.childNodes.length) bubble.append(links);
    const old = (c.buttons || []).filter(
      (b) =>
        b.value?.cardId !== p.cardId &&
        b.value?.cardId !== p.contextProposal?.cardId,
    );
    if (old.length) {
      const actions = el("div", null, "history-actions");
      for (const b of old) {
        const label = el("span", b.label, "past-action");
        label.title = "历史操作，请使用当前待办";
        actions.append(label);
      }
      bubble.append(actions);
    }
  } else {
    bubble.append(el("p", readableMentions(view.text)));
  }
  content.append(bubble);
  wrap.append(picture, content);
  return wrap;
}
const approvalText = (value) =>
  value == null ? "—" : typeof value === "object" ? JSON.stringify(value) : String(value);
function renderApprovalPanel(p, spec, saved) {
  const panel = el("section", null, "approval-panel");
  panel.append(
    el("div", `审批关口 · ${approvalText(spec.riskLevel)} · ${spec.status === "expired" ? "已过期" : "待审批"}`, "approval-panel-head"),
  );
  const section = (number, title) => {
    const box = el("section", null, "approval-section");
    box.append(el("h3", `${number}. ${title}`));
    panel.append(box);
    return box;
  };
  const evidence = section(1, "触发依据");
  const lines = Array.isArray(spec.triggerEvidence) ? spec.triggerEvidence : [spec.triggerEvidence];
  for (const item of lines.filter((item) => item != null && item !== ""))
    evidence.append(el("p", approvalText(item)));
  if (!evidence.querySelector("p")) evidence.append(el("p", "暂无补充实测依据"));
  const diff = section(2, "参数变更 Diff + 影响范围");
  const items = Array.isArray(spec.paramDiff) ? spec.paramDiff : spec.paramDiff ? [spec.paramDiff] : [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    diff.append(el("p", `${approvalText(item.label || item.field || "变更参数")}：${approvalText(item.before)} → ${approvalText(item.after)}${item.unit ? ` ${approvalText(item.unit)}` : ""}`));
    if (item.min !== undefined || item.max !== undefined)
      diff.append(el("small", `可调范围：${approvalText(item.min)} ～ ${approvalText(item.max)}`));
  }
  if (!items.length) diff.append(el("p", "按当前执行方案生效"));
  diff.append(el("p", `影响范围：${approvalText(spec.impactScope)}`));
  section(3, "风险与止损线").append(el("p", approvalText(spec.stopLossRule || "执行过程中如核心指标触发止损阈值将立即暂停")));
  const rollback = section(4, "一键回滚方案 + 过期时间");
  rollback.append(el("p", approvalText(spec.rollbackPlan || "立即暂停本次变更并恢复上一版基线配置")));
  rollback.append(el("small", `审批截止：${Number.isFinite(Date.parse(spec.expiresAt)) ? new Date(spec.expiresAt).toLocaleString("zh-CN") : "时间无效"}`));
  const previews = p.artifactPreviews || [];
  if (previews.length) {
    const links = el("div", null, "approval-previews");
    for (const preview of previews) {
      const url = safeUrl(preview.url);
      if (!url) continue;
      const a = el("a", `预览 · ${approvalText(preview.name)} ↗`);
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      links.append(a);
    }
    panel.append(links);
  }
  if (spec.status !== "waiting" || !p.currentActions?.includes("confirm")) {
    panel.append(el("p", spec.status === "expired" ? "该审批单已过期，请重新生成审批卡。" : "当前审批暂不可操作，请按项目提示处理。", "muted"));
    return panel;
  }
  const modified = el("input");
  modified.type = "text";
  modified.maxLength = 120;
  modified.placeholder = "输入修改后的目标参数值";
  modified.setAttribute("aria-label", "改参执行值");
  modified.value = saved.modified_value || "";
  modified.oninput = () => saveDraft(p.cardId, "modified_value", modified.value);
  const reason = el("select");
  reason.setAttribute("aria-label", "驳回原因");
  reason.append(el("option", "选择驳回原因"));
  reason.firstChild.value = "";
  for (const choice of spec.rejectReasons || []) {
    const option = el("option", approvalText(choice));
    option.value = approvalText(choice);
    reason.append(option);
  }
  reason.value = saved.reject_reason || "";
  reason.onchange = () => saveDraft(p.cardId, "reject_reason", reason.value);
  const note = el("input");
  note.type = "text";
  note.maxLength = 4000;
  note.placeholder = "补充说明或审批备注（选填）";
  note.setAttribute("aria-label", "审批备注");
  note.value = saved.feedback_note || "";
  note.oninput = () => saveDraft(p.cardId, "feedback_note", note.value);
  const fields = el("div", null, "approval-fields");
  const modifyField = el("label", "改参执行值");
  modifyField.append(modified);
  const reasonField = el("label", "驳回原因");
  reasonField.append(reason);
  const noteField = el("label", "补充说明");
  noteField.append(note);
  fields.append(modifyField, reasonField, noteField);
  panel.append(fields);
  const controls = el("div", null, "approval-buttons");
  const submit = (kind) => async () => {
    for (const control of controls.querySelectorAll("button")) control.disabled = true;
    const ok = await action(p, kind, {
      value: {
        action: "package_" + kind, projectId: p.id, stage: p.stage, cardId: p.cardId,
        packageId: spec.packageId, nodeId: spec.nodeId,
        approvalId: spec.approvalId, checkpointId: spec.checkpointId,
        riskLevel: spec.riskLevel, expiresAt: spec.expiresAt,
      },
      formValue: {
        modified_value: modified.value, reject_reason: reason.value,
        feedback_note: note.value,
      },
    });
    if (ok) drafts.delete(p.cardId);
    else for (const control of controls.querySelectorAll("button")) control.disabled = false;
  };
  controls.append(
    button("批准执行", submit("confirm"), "primary"),
    button("改参执行", submit("modify")),
    button("驳回并记录原因", submit("reject"), "danger"),
  );
  panel.append(controls);
  return panel;
}
function projectControls(p) {
  const outer = el("div", null, "current-controls");
  if (!p.currentActions?.length && !p.contextProposal && !p.error) return outer;
  const role = p.roles.find(
    (r) => r.id === (p.cardRole || p.definition.coordinator),
  );
  const head = el("div", null, "control-head");
  head.append(
    avatar(role || { id: "chief" }),
    el("strong", (role?.name || "团队") + " · " + stageName(p)),
  );
  outer.append(head);
  const saved = drafts.get(p.cardId) || {};
  const summary = p.error || p.waitingFor || p.activity;
  if (summary && summary !== stageName(p))
    outer.append(el("p", summary, p.error ? "error" : "muted"));
  const structuredApproval = p.approvalCard && ["waiting", "expired"].includes(p.approvalCard.status);
  if (structuredApproval) outer.append(renderApprovalPanel(p, p.approvalCard, saved));
  const feedback = el("input");
  feedback.type = "text";
  feedback.maxLength = 4000;
  feedback.placeholder = "需要调整哪些内容？";
  feedback.setAttribute("aria-label", "修改意见");
  feedback.dataset.draft = "feedback";
  feedback.value = saved.feedback || "";
  feedback.oninput = () => saveDraft(p.cardId, "feedback", feedback.value);
  const actions = el("div", null, "actions");
  if (!structuredApproval && p.currentActions.includes("reject")) actions.append(feedback);
  if (p.questions && p.currentActions.includes("answer")) {
    const controls = {};
    for (const q of p.questions.questions) {
      const label = el("label", q.question),
        s = el("select");
      q.options.forEach((text, i) => {
        const o = el("option", text);
        o.value = i;
        s.append(o);
      });
      s.value = saved["question-" + q.id] ?? q.recommended;
      s.onchange = () => saveDraft(p.cardId, "question-" + q.id, s.value);
      controls[q.id] = s;
      label.append(s);
      outer.append(label);
    }
    const extra = el("input");
    extra.type = "text";
    extra.placeholder = "其他补充";
    extra.value = saved.extra || "";
    extra.oninput = () => saveDraft(p.cardId, "extra", extra.value);
    outer.append(extra);
    actions.append(
      button(
        "提交回答",
        async () => {
          const ok = await action(p, "answer", {
            formValue: {
              ...Object.fromEntries(
                Object.entries(controls).map(([id, e]) => [id, e.value]),
              ),
              extra: extra.value,
            },
          });
          if (ok) drafts.delete(p.cardId);
        },
        "primary",
      ),
    );
  }
  for (const a of p.currentActions.filter((a) => a !== "answer" &&
      !(structuredApproval && ["confirm", "modify", "reject"].includes(a)))) {
    const b = button(
      {
        confirm: p.pendingReview
          ? "审核通过"
          : p.stage === "accept"
            ? "确认交付"
            : p.waitingFor || "确认",
        reject: "提出修改",
        retry: "重试",
        end: "结束项目",
        stop: "停下",
      }[a],
      async () => {
        b.disabled = true;
        const ok = await action(
          p,
          a,
          a === "reject" ? { feedback: feedback.value } : {},
        );
        if (ok) drafts.delete(p.cardId);
        b.disabled = false;
      },
      a === "confirm" || a === "retry" ? "primary" : "",
    );
    actions.append(b);
  }
  outer.append(actions);
  if (p.contextProposal) {
    const o = p.contextProposal,
      d = el("section", null, "context-offer");
    d.append(
      el("h3", "补充与修改待确认"),
      el("p", o.actor + "：" + o.text),
      button(
        "确认交给同事",
        () => action({ ...p, cardId: o.cardId }, "context_apply"),
        "primary",
      ),
      button("先只记录", () =>
        action({ ...p, cardId: o.cardId }, "context_dismiss"),
      ),
    );
    outer.append(d);
  }
  return outer;
}
function saveDraft(id, key, value) {
  drafts.set(id, { ...drafts.get(id), [key]: value });
}
function showWorkflow(p) {
  const box = $("#workflow-content");
  box.replaceChildren(workflowView(p.definition, p));
  if (p.reviews?.length) {
    box.append(el("h3", "阶段审核记录"));
    for (const r of p.reviews)
      box.append(
        el("p", `${r.actor} · ${r.passed ? "通过" : "未通过"} · ${r.summary}`),
      );
  }
  const audit = el("details");
  audit.append(el("summary", "来源与确认记录"));
  audit.ontoggle = async () => {
    if (audit.open && audit.childNodes.length === 1) {
      const pre = el("pre", "正在读取…");
      audit.append(pre);
      try {
        pre.textContent = JSON.stringify(
          await get(
            "/api/packages/evidence?" +
              new URLSearchParams({ projectId: p.id }),
          ),
          null,
          2,
        );
      } catch (e) {
        pre.textContent = e.message;
      }
    }
  };
  box.append(audit);
  $("#workflow-dialog").showModal();
}
function artifactTimeline(p) {
  const sidebar = el("aside", null, "artifact-timeline"),
    head = el("div", null, "timeline-head");
  head.append(
    el("h2", "交付物"),
    el("small", "最新在上"),
    button(
      "关闭",
      () => $("#detail").classList.remove("show-deliverables"),
      "mobile-artifacts",
    ),
  );
  sidebar.append(head);
  if (p.application) {
    const app = el("div", null, "artifact-item");
    app.append(
      el("strong", "可运行应用"),
      el(
        "small",
        p.application.status === "running"
          ? "本机服务运行中"
          : "本机服务已停止",
      ),
    );
    if (p.application.status === "running")
      app.append(externalLink("打开应用 ↗", p.application.url));
    sidebar.append(app);
  }
  if (p.definition?.application) {
    const config = el('details', null, 'artifact-item');
    config.append(el('summary', '应用配置'));
    const names = el('small', '展开后读取配置项名称，密钥值不会显示。');
    const key = el('input'), value = el('input');
    key.placeholder = '变量名，如 APPROVER_SECRET';
    key.setAttribute('aria-label', '应用变量名');
    value.placeholder = '变量值';
    value.type = 'password';
    value.setAttribute('aria-label', '应用变量值');
    const update = async next => {
      try {
        const result = await post('/api/packages/app-config', { chatId: p.chatId, key: key.value.trim(), value: next });
        value.value = '';
        names.textContent = result.keys.length ? '已配置：' + result.keys.join('、') : '尚未配置应用变量';
        notice(result.error ? '配置未应用：' + result.error : result.applied ? '配置已应用，服务已通过健康检查' : '配置已保存，发布时生效');
        if (result.applied) await refresh();
      } catch (error) { value.value = ''; notice(error.message); }
    };
    const actions = el('div', null, 'actions');
    actions.append(button('保存并应用', () => update(value.value), 'primary'), button('移除变量', () => update(null)));
    config.append(names, key, value, actions);
    config.ontoggle = async () => {
      if (!config.open) return;
      try {
        const result = await get('/api/packages/app-config?projectId=' + encodeURIComponent(p.id));
        names.textContent = result.keys.length ? '已配置：' + result.keys.join('、') : '尚未配置应用变量';
      } catch (error) { names.textContent = error.message; }
    };
    sidebar.append(config);
  }
  const artifacts = [...p.artifacts].sort((a, b) =>
    String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")),
  );
  for (const [i, a] of artifacts.entries()) {
    const d = el("div", null, "artifact-event"),
      card = el("div", null, "artifact-item"),
      top = el("div", null, "artifact-heading");
    d.append(el("small", dateLabel(a.updatedAt)));
    const title = button(a.name, () => showArtifact(p, a.id), "artifact-title");
    title.prepend(icon("file"));
    title.title = "预览" + a.name;
    top.append(title);
    const doc = p.documents?.items.find((x) => x.artifactId === a.id);
    if (doc?.url && doc.shared) {
      const jump = externalLink("↗", doc.url);
      jump.textContent = "↗";
      jump.title = "在飞书打开" + a.name;
      jump.setAttribute("aria-label", "在飞书打开" + a.name);
      top.append(jump);
    }
    card.append(top);
    if (i === 0 && a.title && a.title !== a.name) {
      const subtitle = el("p", a.title, "artifact-document-title");
      subtitle.title = a.title;
      card.append(subtitle);
    }
    const author = p.roles.find((r) => r.id === a.role),
      meta = el("div", null, "artifact-author");
    if (author)
      meta.append(roleChip(author, () => showRole(p.definition, author.id)));
    else meta.append(el("small", "作者未记录"));
    if (i === 0 && p.stageType === "gate")
      meta.append(el("span", "待确认", "badge waiting"));
    card.append(meta);
    if (doc?.error || doc?.feedbackError)
      card.append(el("small", doc.error || doc.feedbackError, "error"));
    else if (doc?.updatedAt)
      card.title = "飞书同步：" + dateLabel(doc.updatedAt);
    d.append(card);
    sidebar.append(d);
  }
  if (!p.artifacts.length)
    sidebar.append(el("p", "产物生成后会显示在这里。", "muted"));
  const footer = el("div", null, "timeline-footer");
  footer.append(el("small", "点击文稿预览 · ↗ 在飞书打开"));
  if (p.documents?.enabled)
    footer.append(
      button(
        "同步",
        async () => {
          try {
            await post("/api/packages/documents", { chatId: p.chatId });
            notice("文稿与评论已同步");
            await refresh();
          } catch (e) {
            notice(e.message);
          }
        },
        "text-button",
      ),
    );
  sidebar.append(footer);
  return sidebar;
}
function renderDetail(p) {
  const box = $("#detail"),
    same = box.dataset.project === p.id,
    oldScroll = box.querySelector(".conversation-scroll")?.scrollTop;
  if (
    same &&
    box.contains(document.activeElement) &&
    ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)
  )
    return false;
  box.dataset.project = p.id;
  const header = el("div", null, "project-header");
  const projectHeading = el("h1", p.name);
  projectHeading.title = p.name;
  header.append(
    projectHeading,
    el("span", stageName(p), "badge " + projectStatus(p)),
    button("查看流程", () => showWorkflow(p)),
    button(
      "交付物",
      () => box.classList.toggle("show-deliverables"),
      "mobile-artifacts",
    ),
  );
  if (p.chatLink) header.append(externalLink("打开飞书群 ↗", p.chatLink));
  box.replaceChildren(header);
  const main = el("div", null, "project-chat"),
    top = el("div", null, "conversation-title");
  top.append(el("h2", "项目对话"), el("small", "自项目创建起的完整记录"));
  const scroller = el("div", null, "conversation-scroll");
  scroller.id = "discussion-history";
  scroller.dataset.project = p.id;
  const state = conversationCache.get(p.id) || {
    rows: new Map(),
    cursor: null,
    initialized: false,
  };
  conversationCache.set(p.id, state);
  const more = button(
    "查看更早记录",
    () => loadDiscussion(p, true),
    "older-messages",
  );
  more.hidden = state.initialized && state.cursor == null;
  main.append(top);
  const items = el("div", null, "conversation-items");
  scroller.append(more, items);
  main.append(scroller);
  const newItems = button(
    "有新消息 · 回到最新",
    () => {
      scroller.scrollTop = scroller.scrollHeight;
      newItems.hidden = true;
    },
    "new-messages",
  );
  newItems.hidden = true;
  main.append(newItems);
  const composer = el("form", null, "composer"),
    saved = drafts.get(p.id) || {},
    recipient = el("select");
  recipient.setAttribute("aria-label", "发送给角色");
  for (const r of p.roles) {
    const o = el("option", r.name);
    o.value = r.id;
    recipient.append(o);
  }
  recipient.value = saved.role || p.definition.coordinator;
  const recipientAvatar = el("span", null, "recipient-avatar");
  const drawRecipient = () =>
    recipientAvatar.replaceChildren(
      avatar(p.roles.find((r) => r.id === recipient.value) || p.roles[0]),
    );
  drawRecipient();
  recipient.onchange = () => {
    saveDraft(p.id, "role", recipient.value);
    drawRecipient();
  };
  const label = el("label", "发给");
  label.append(recipientAvatar, recipient);
  const text = el("textarea");
  text.rows = 1;
  text.placeholder = "补充想法，或对同事说…";
  text.setAttribute("aria-label", "项目消息");
  text.value = saved.message || "";
  text.oninput = () => saveDraft(p.id, "message", text.value);
  const send = button("发送", () => {}, "primary");
  send.type = "submit";
  composer.append(label, text, send);
  composer.onsubmit = async (e) => {
    e.preventDefault();
    if (!text.value.trim()) return;
    send.disabled = true;
    const sent = text.value;
    try {
      await post("/api/packages/message", {
        chatId: p.chatId,
        role: recipient.value,
        text: sent,
      });
      if (text.value === sent) {
        text.value = "";
        saveDraft(p.id, "message", "");
      }
      await loadDiscussion(p);
    } catch (e) {
      notice(e.message);
    } finally {
      send.disabled = false;
    }
  };
  text.onkeydown = (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      composer.requestSubmit();
    }
  };
  main.append(composer);
  box.append(main, artifactTimeline(p));
  paintMessages(p, state);
  scroller.scrollTop = same
    ? oldScroll
    : (state.scroll ?? scroller.scrollHeight);
  scroller.onscroll = () => {
    state.scroll = scroller.scrollTop;
  };
  return true;
}
function paintMessages(p, state) {
  const scroller = $("#discussion-history");
  if (!scroller || scroller.dataset.project !== p.id) return;
  const items = scroller.querySelector(".conversation-items");
  items.replaceChildren();
  for (const row of [...state.rows.values()].sort(
    (a, b) => a.index - b.index,
  )) {
    const m = chatMessage(row, p);
    if (m) {
      if (row.index === state.jumpIndex && route().get("at") === state.target)
        m.classList.add("highlight-message");
      items.append(m);
    }
  }
  items.append(projectControls(p));
  if (!state.rows.size) items.prepend(el("p", "暂无留存的对话", "empty-page"));
  const more = scroller.querySelector(".older-messages");
  more.hidden = state.initialized && state.cursor == null;
}
async function loadDiscussion(p, older = false) {
  const state = conversationCache.get(p.id);
  if (!state || state.loading) return;
  const box = $("#discussion-history");
  if (!box || box.dataset.project !== p.id) return;
  state.loading = true;
  const oldHeight = box.scrollHeight,
    oldTop = box.scrollTop,
    atBottom = oldHeight - oldTop - box.clientHeight < 60;
  try {
    const query = {
      projectId: p.id,
      paginated: "1",
      ...(state.rows.size
        ? { loadedFrom: Math.min(...state.rows.keys()) }
        : {}),
      ...(older && state.cursor != null ? { beforeIndex: state.cursor } : {}),
    };
    const page = await get("/api/messages?" + new URLSearchParams(query));
    if (!box.isConnected) return;
    const incoming = [...page.items, ...(page.updates || [])],
      lastIndex = Math.max(-1, ...state.rows.keys()),
      hasNew =
        state.initialized &&
        !older &&
        incoming.some((row) => row.index > lastIndex),
      changed =
        older ||
        state.dirty ||
        incoming.some(
          (row) =>
            JSON.stringify(state.rows.get(row.index)) !== JSON.stringify(row),
        );
    for (const row of incoming) state.rows.set(row.index, row);
    if (older || !state.initialized) state.cursor = page.nextCursor;
    const initial = !state.initialized;
    state.initialized = true;
    if (changed) {
      if (
        box.contains(document.activeElement) &&
        ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)
      ) {
        state.dirty = true;
        return;
      }
      paintMessages(p, state);
      state.dirty = false;
      box.scrollTop = older
        ? oldTop + box.scrollHeight - oldHeight
        : initial || atBottom
          ? box.scrollHeight
          : oldTop;
      if (hasNew && !initial && !atBottom)
        $("#detail .new-messages").hidden = false;
    }
    const target = route().get("at");
    if (target && state.target !== target) {
      const rows = [...state.rows.values()];
      if (state.cursor != null && rows.every((r) => r.at > target)) {
        state.loading = false;
        return loadDiscussion(p, true);
      }
      const element = [...box.querySelectorAll("[data-at]")].find(
        (n) => n.dataset.at >= target,
      );
      element?.scrollIntoView({ block: "center" });
      box
        .querySelector(".highlight-message")
        ?.classList.remove("highlight-message");
      element?.classList.add("highlight-message");
      state.jumpIndex = element ? Number(element.dataset.index) : null;
      state.target = target;
    }
  } catch (e) {
    notice("读取对话失败：" + e.message);
  } finally {
    state.loading = false;
  }
}

function renderSettings() {
  const pack = currentTeam();
  if (!pack) return;
  $("#settings-content").replaceChildren(
    connectionPanel(pack),
    el(
      "div",
      `整套服务：${scheduler.active ?? 0} 个任务执行中 · ${scheduler.queued ?? 0} 个排队 · 并发上限 ${scheduler.limit ?? "未提供"}`,
      "panel",
    ),
    el(
      "p",
      "角色提示词、Skill 与任务记录可从底部头像打开。服务由本机或服务器上的常驻程序运行。",
      "muted",
    ),
  );
}
async function refresh(incremental = false) {
  if (running) {
    if (incremental) pendingDelta = true;
    return;
  }
  running = true;
  try {
    if (incremental) {
      const delta = await get("/api/packages/changes?after=" + changeCursor);
      if (delta.reset || delta.legacy) incremental = false;
      else {
        changeCursor = delta.cursor;
        if (delta.projects.length) {
          const merged = new Map(
            data.projects.map((project) => [project.id, project]),
          );
          for (const project of delta.projects) merged.set(project.id, project);
          data = { ...data, projects: [...merged.values()] };
        }
        if (!delta.projects.length && !delta.messages.length) return;
      }
    }
    if (!incremental) {
      const [packages, state] = await Promise.all([
        get("/api/packages"),
        get("/api/state"),
      ]);
      data = packages;
      all = state.projects;
      scheduler = state.scheduler || {};
      changeCursor = packages.cursor || 0;
    }
    if (route().get("archive"))
      legacyArchiveProjects = await get("/api/project-archives");
    $("#capacity").replaceChildren(
      el("span", null, "dot online"),
      el("span", "服务运行中"),
    );
    $("#capacity").title = "最近同步：" + new Date().toLocaleTimeString();
    selected =
      route().get("project") || decodeURIComponent(location.hash.slice(1));
    renderSidebar();
    const project = data.projects.find((p) => p.id === selected),
      role = route().get("role");
    $("#overview").hidden = !!project || !!role;
    $("#detail").hidden = !project;
    $("#role-page").hidden = !role;
    $("#content").classList.toggle("full-project", !!project);
    const key = JSON.stringify(
      project || {
        team: currentTeam(),
        projects: projectsFor(currentTeam()),
        legacyArchives: legacyArchiveProjects,
        archive: route().get("archive"),
        dossier: route().get("dossier"),
      },
    );
    if (role) renderRolePage();
    else if (key !== renderedKey) {
      if (project) {
        if (renderDetail(project) !== false) renderedKey = key;
      } else if (
        document.activeElement?.dataset.focusKey !== "project-filter"
      ) {
        renderOverview();
        renderedKey = key;
      }
    }
    renderDock();
    maybeArrive();
    if ($("#ecosystem").open) renderCatalog();
    if (project) await loadDiscussion(project);
    if ($("#create").open) updateConnection();
  } catch (e) {
    $("#capacity").replaceChildren(
      el("span", null, "dot blocked"),
      el("span", "连接中断"),
    );
    $("#capacity").title = "显示上次同步结果，状态可能已变化";
    notice("读取失败：" + e.message);
  } finally {
    running = false;
    if (pendingDelta) {
      pendingDelta = false;
      queueMicrotask(() => void refresh(true));
    }
  }
}
function updateConnection() {
  const pack = createPack;
  if (!pack) return;
  const ready = data.packages.find((p) => p.id === pack.id)?.feishuReady;
  $("#bindings").textContent = ready
    ? "全部机器人已连接，新项目将创建独立工作群。"
    : "请先扫码连接当前团队，或选择仅本机试跑。";
  $("#connect-create").hidden = !!ready;
  $("#start").disabled =
    creating || ($("#channel").value === "feishu" && !ready);
}
function fillTeam() {
  const pack = createPack;
  if (!pack) return;
  $("#team-description").textContent = pack.description;
  $("#example").replaceChildren();
  const blank = el("option", "自行填写目标");
  blank.value = "";
  $("#example").append(blank);
  for (const [i, example] of (pack.examples || []).entries()) {
    const o = el("option", example.name);
    o.value = i;
    $("#example").append(o);
  }
  updateConnection();
}
$("#new").onclick = () => {
  if (!data.packages.length) return notice("请先安装团队包");
  createPack = currentTeam();
  requestId = crypto.randomUUID();
  createFingerprint = null;
  $("#create-form").reset();
  const o = el("option", `${createPack.name} · v${createPack.version}`);
  o.value = createPack.id;
  $("#package").replaceChildren(o);
  $("#create-error").textContent = "";
  fillTeam();
  $("#create").showModal();
};
$("#connect-create").onclick = () => connect(createPack);
$("#channel").onchange = updateConnection;
$("#source-close").onclick = () => $("#source").close();
$("#example").onchange = () => {
  const example = createPack?.examples?.[Number($("#example").value)];
  if ($("#example").value !== "" && example) {
    $("#name").value = example.name.slice(0, 60);
    $("#demand").value = example.demand;
  }
};
$("#cancel").onclick = () => $("#create").close();
$("#create-form").onsubmit = async (e) => {
  e.preventDefault();
  if (creating) return;
  creating = true;
  $("#start").disabled = true;
  try {
    const p = createPack;
    const opts = {
      package: { id: p.id, version: p.version, hash: p.hash },
      text: $("#demand").value,
      name: $("#name").value,
      channel: $("#channel").value,
      reviewMode: $("#review-mode").value || undefined,
    };
    const fingerprint = JSON.stringify(opts);
    if (fingerprint !== createFingerprint) {
      requestId = crypto.randomUUID();
      createFingerprint = fingerprint;
    }
    opts.requestId = requestId;
    const project = await post("/api/packages/projects", opts);
    $("#create").close();
    location.hash = new URLSearchParams({ team: p.id, project: project.id });
    await refresh();
  } catch (e) {
    $("#create-error").textContent = e.message;
  } finally {
    creating = false;
    updateConnection();
  }
};
for (const [id, glyph] of [
  ["board-nav", "board"],
  ["archive-nav", "file"],
  ["ecosystem-open", "layers"],
  ["settings-open", "settings"],
])
  $("#" + id).prepend(icon(glyph));
$("#board-nav").onclick = () => showBoard();
$("#archive-nav").onclick = () => showBoard(true);
$("#ecosystem-open").onclick = () => {
  renderCatalog();
  $("#ecosystem").showModal();
};
$("#ecosystem-close").onclick = () => $("#ecosystem").close();
$("#settings-open").onclick = () => {
  renderSettings();
  $("#settings").showModal();
};
$("#settings-close").onclick = () => $("#settings").close();
$("#artifact-close").onclick = () => {
  $("#artifact-preview").close();
  artifactRequest++;
};
$("#workflow-close").onclick = () => $("#workflow-dialog").close();
$("#role-popover").onmouseenter = () => clearTimeout(popTimer);
$("#role-popover").onmouseleave = () => {
  if (!popPinned) popTimer = setTimeout(closePopover, 240);
};
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("#role-popover, .avatar-button")) closePopover();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closePopover();
});
window.addEventListener("resize", () => popRole && positionPopover());
if (route().get("view")) location.replace("/legacy" + location.hash);
window.addEventListener("hashchange", () => {
  arrivalTeam = null;
  cancelArrival?.();
  closePopover();
  renderedKey = null;
  void refresh();
});
await refresh();
setInterval(() => void refresh(), 60000);
if (route().get("new")) $("#new").click();

const liveEvents = new EventSource("/api/events");
let liveRefresh;
liveEvents.addEventListener("change", (event) => {
  let cursor;
  try {
    cursor = JSON.parse(event.data).cursor;
  } catch {}
  if (cursor !== undefined && cursor <= changeCursor) return;
  clearTimeout(liveRefresh);
  liveRefresh = setTimeout(
    () => void refresh(cursor === undefined ? false : true),
    120,
  );
});
