import { page } from "./render.js";

const ADMIN_CSS = `
.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:24px}
.top h1{font-size:20px;margin:0}
.panel{border:1px solid var(--border);border-radius:var(--radius);padding:16px;margin-bottom:20px;background:var(--bg)}
.panel h2{font-size:15px;margin:0 0 12px}
label{display:block;font-size:13px;color:var(--text-muted);margin:10px 0 4px}
input,textarea,select{width:100%;font:inherit;font-size:14px;color:var(--text);background:var(--bg);border:1px solid var(--border);border-radius:var(--radius);padding:7px 10px}
textarea{font-family:var(--mono);min-height:160px;resize:vertical}
.row{display:flex;gap:12px;flex-wrap:wrap}.row>*{flex:1;min-width:160px}
.drop{border:1px dashed var(--border);border-radius:var(--radius);padding:20px;text-align:center;color:var(--text-muted);cursor:pointer}
.drop.over{border-color:var(--accent);color:var(--accent)}
.tabs{display:flex;gap:4px;margin-bottom:8px}
.tabs button{background:none;border:1px solid transparent;border-radius:var(--radius);padding:4px 10px;font:inherit;font-size:13px;color:var(--text-muted);cursor:pointer}
.tabs button.on{border-color:var(--border);color:var(--text);background:var(--surface)}
.actions{margin-top:14px;display:flex;gap:10px;align-items:center}
.btn.ghost{background:none;color:var(--text);border:1px solid var(--border)}
.btn.danger{background:none;color:var(--danger);border:1px solid var(--border)}
.btn.sm{padding:3px 10px;font-size:12px}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--border);vertical-align:middle}
th{color:var(--text-muted);font-weight:500}
td.t{word-break:break-all}
td.n{white-space:nowrap;font-family:var(--mono);font-size:12px;color:var(--text-muted)}
td.a{white-space:nowrap;text-align:right}
.kind{font-family:var(--mono);font-size:11px;border:1px solid var(--border);border-radius:4px;padding:1px 5px;color:var(--text-muted)}
#msg{font-size:13px}
#msg.err{color:var(--danger)}
.result{margin-top:12px;padding:10px;border-radius:var(--radius);background:var(--surface);border:1px solid var(--border);word-break:break-all;font-size:13px;display:none}
.hidden{display:none}
.expiry{display:flex;gap:6px}.expiry>*{flex:1;min-width:0}
td.n.soon{color:var(--danger)}
tr.edit td{background:var(--surface)}
.owner{font-family:var(--mono);font-size:11px;color:var(--text-muted);margin-left:6px}
#who{font-size:13px;margin-right:10px}
.tokenbox{margin-top:12px;padding:10px;border-radius:var(--radius);background:var(--surface);border:1px solid var(--border);font-size:13px}
.tokenbox code{word-break:break-all}
.tokenbox pre{margin:8px 0 0;font-family:var(--mono);font-size:12px;white-space:pre-wrap;word-break:break-all}
.editbox{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.editbox .expiry{flex:1;min-width:260px}
`;

export function homePage(): string {
  return page({
    title: "见山 Verve",
    noindex: false,
    body: `<div class="center"><div style="text-align:center;max-width:520px">
<h1 style="font-size:40px;margin:0 0 8px">见山 <span class="muted" style="font-weight:400">Verve</span></h1>
<p class="muted">开门见山，点开即见内容。自托管的 AI 内容分享服务。</p>
<p style="margin-top:24px"><a class="btn" href="/admin">管理后台</a></p>
</div></div>`,
  });
}

export function adminPage(): string {
  return page({
    title: "Verve 管理",
    css: undefined,
    head: `<style>${ADMIN_CSS}</style><script src="/assets/admin.js" defer></script>`,
    body: `<main class="wrap">
<div class="top"><h1>见山 Verve</h1><div><span id="who" class="muted"></span><button id="logout" class="btn ghost sm hidden">退出</button></div></div>

<section id="login" class="panel hidden">
  <h2>输入 API Token</h2>
  <p class="muted" style="font-size:13px;margin:0">管理员用部署时设置的 <code>VERVE_API_TOKEN</code>，用户用管理员分配的 Token。只保存在本浏览器。</p>
  <label for="token">Token</label>
  <input id="token" type="password" autocomplete="current-password">
  <div class="actions"><button id="loginBtn" class="btn">进入</button><span id="loginMsg" class="muted"></span></div>
</section>

<div id="main" class="hidden">
<section class="panel">
  <h2>新建分享</h2>
  <div class="tabs"><button data-tab="file" class="on">上传文件</button><button data-tab="text">粘贴内容</button></div>
  <div id="tab-file">
    <div id="drop" class="drop">拖拽文件到这里，或点击选择<br><span style="font-size:12px">支持 .md .html .txt .json .png .jpg .svg .pdf 等</span></div>
    <input id="file" type="file" class="hidden">
  </div>
  <div id="tab-text" class="hidden">
    <label for="filename">文件名（扩展名决定渲染方式）</label>
    <input id="filename" placeholder="report.md">
    <label for="content">内容</label>
    <textarea id="content" placeholder="# 标题&#10;&#10;正文…"></textarea>
  </div>
  <div class="row">
    <div><label for="title">标题（可选）</label><input id="title" placeholder="默认取文档标题"></div>
    <div><label for="expires">有效期</label><div id="expiresBox"></div></div>
  </div>
  <div class="actions"><button id="submit" class="btn">生成链接</button><span id="msg"></span></div>
  <div id="result" class="result"></div>
</section>

<section id="usersPanel" class="panel hidden">
  <h2>用户 <span id="userCount" class="muted"></span></h2>
  <p class="muted" style="font-size:13px;margin:0">用户用自己的 Token 配置 MCP 或登录后台，只能管理自己的分享，链接为 <code id="userPattern"></code>。</p>
  <div class="actions"><input id="newUser" placeholder="用户名，如 user001" autocomplete="off" style="max-width:260px"><button id="addUser" class="btn">新建用户</button><span id="userMsg"></span></div>
  <div id="tokenBox" class="tokenbox hidden"></div>
  <table style="margin-top:12px"><thead><tr><th>用户名</th><th>分享数</th><th>创建</th><th></th></tr></thead><tbody id="users"></tbody></table>
  <p id="noUsers" class="muted hidden" style="font-size:13px">还没有用户。</p>
</section>

<section class="panel">
  <h2><span id="listTitle">我的分享</span> <span id="count" class="muted"></span></h2>
  <table><thead><tr><th>标题</th><th>类型</th><th>大小</th><th>创建</th><th>过期</th><th></th></tr></thead><tbody id="list"></tbody></table>
  <p id="empty" class="muted hidden" style="font-size:13px">还没有分享。</p>
</section>
</div>
</main>`,
  });
}

export const ADMIN_JS = String.raw`(() => {
const $ = (id) => document.getElementById(id);
const KEY = "verve_token";
let token = localStorage.getItem(KEY) || "";
let tab = "file";
let me = null;
let picked = null;

function show(el, on) { el.classList.toggle("hidden", !on); }
function fmtSize(b) { return b < 1024 ? b + " B" : b < 1048576 ? (b / 1024).toFixed(1) + " KB" : (b / 1048576).toFixed(1) + " MB"; }
function el(tag, props, ...kids) { const e = document.createElement(tag); Object.assign(e, props || {}); for (const k of kids) e.append(k); return e; }

async function api(path, opts = {}) {
  const res = await fetch("/api" + path, { ...opts, headers: { ...(opts.headers || {}), Authorization: "Bearer " + token } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
  return data;
}

const PRESETS = [["never", "永久"], ["3600", "1 小时"], ["86400", "1 天"], ["604800", "7 天"], ["2592000", "30 天"], ["7776000", "90 天"], ["custom", "指定时间…"]];

function localInput(d) { const p = (n) => String(n).padStart(2, "0"); return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes()); }

/** Preset lifetimes plus a custom date; value() gives { expires_in } or { expires_at } for the API. */
function expiryPicker(id, current) {
  const sel = el("select", { id: id || "", autocomplete: "off" });
  for (const [v, t] of PRESETS) sel.append(el("option", { value: v, textContent: t }));
  const at = el("input", { type: "datetime-local", className: "hidden", title: "过期时间", autocomplete: "off" });
  const wrap = el("div", { className: "expiry" }, sel, at);
  const sync = () => { show(at, sel.value === "custom"); at.min = localInput(new Date()); };
  sel.onchange = () => { sync(); if (sel.value === "custom" && !at.value) at.value = localInput(new Date(Date.now() + 7 * 86400000)); };
  if (current) { sel.value = "custom"; at.value = localInput(new Date(current)); }
  sync();
  if (id) addEventListener("pageshow", sync);
  wrap.value = () => {
    if (sel.value !== "custom") return { expires_in: sel.value };
    if (!at.value) throw new Error("请选择过期时间");
    const t = new Date(at.value);
    if (t.getTime() <= Date.now()) throw new Error("过期时间必须晚于现在");
    return { expires_at: t.toISOString() };
  };
  return wrap;
}

function expiryText(s) {
  if (!s.expires_at) return "永久";
  const d = new Date(s.expires_at);
  return d.toLocaleDateString() + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); const t = btn.textContent; btn.textContent = "已复制"; setTimeout(() => (btn.textContent = t), 1200); }
  catch { prompt("复制链接", text); }
}

async function refresh() {
  const { shares, total } = await api("/shares?limit=1000");
  const tbody = $("list");
  tbody.replaceChildren();
  $("count").textContent = total ? "(" + total + ")" : "";
  show($("empty"), total === 0);
  for (const s of shares) {
    const open = el("a", { href: s.url, target: "_blank", rel: "noreferrer", textContent: s.title });
    const titleCell = el("td", { className: "t" }, open);
    if (me && me.admin && s.owner) titleCell.append(el("span", { className: "owner", textContent: "@" + s.owner }));
    const cp = el("button", { className: "btn ghost sm", textContent: "复制链接" });
    cp.onclick = () => copy(s.url, cp);
    const del = el("button", { className: "btn danger sm", textContent: "删除" });
    del.onclick = async () => {
      if (!confirm("删除「" + s.title + "」？链接将立即失效。")) return;
      await api("/shares/" + s.id, { method: "DELETE" });
      refresh();
      if (me && me.admin && s.owner) refreshUsers();
    };
    const soon = s.expires_at && Date.parse(s.expires_at) - Date.now() < 86400000;
    const row = el("tr", {},
      titleCell,
      el("td", {}, el("span", { className: "kind", textContent: s.kind })),
      el("td", { className: "n", textContent: fmtSize(s.size) }),
      el("td", { className: "n", textContent: new Date(s.created_at).toLocaleDateString() }),
      el("td", { className: "n exp" + (soon ? " soon" : ""), textContent: expiryText(s) }));
    const edit = el("button", { className: "btn ghost sm", textContent: "有效期" });
    edit.onclick = () => editExpiry(row, s);
    row.append(el("td", { className: "a" }, cp, " ", edit, " ", del));
    tbody.append(row);
  }
}

function editExpiry(row, s) {
  const next = row.nextElementSibling;
  if (next && next.classList.contains("edit")) { next.remove(); return; }
  const picker = expiryPicker("", s.expires_at);
  const msg = el("span", { className: "muted" });
  const save = el("button", { className: "btn sm", textContent: "保存" });
  const cancel = el("button", { className: "btn ghost sm", textContent: "取消" });
  const tr = el("tr", { className: "edit" }, el("td", { colSpan: 6 }, el("div", { className: "editbox" }, el("span", { textContent: "有效期" }), picker, save, cancel, msg)));
  cancel.onclick = () => tr.remove();
  save.onclick = async () => {
    try {
      await api("/shares/" + s.id, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(picker.value()) });
      refresh();
    } catch (e) { msg.textContent = e.message; msg.className = "err"; }
  };
  row.after(tr);
}

function showToken(name, tok) {
  const box = $("tokenBox");
  const cp = el("button", { className: "btn sm", textContent: "复制 Token" });
  cp.onclick = () => copy(tok, cp);
  const mcp = JSON.stringify({ mcpServers: { verve: { type: "http", url: location.origin + "/mcp", headers: { Authorization: "Bearer " + tok } } } }, null, 2);
  const cpm = el("button", { className: "btn ghost sm", textContent: "复制 MCP 配置" });
  cpm.onclick = () => copy(mcp, cpm);
  const close = el("button", { className: "btn ghost sm", textContent: "我已保存" });
  close.onclick = () => { box.replaceChildren(); show(box, false); };
  box.replaceChildren(
    el("div", {}, el("b", { textContent: name }), " 的 Token（只显示这一次，请立即保存）："),
    el("div", { style: "margin:6px 0" }, el("code", { textContent: tok })),
    el("div", {}, cp, " ", cpm, " ", close),
    el("pre", { textContent: mcp }));
  show(box, true);
}

function setUserMsg(text, err) { $("userMsg").textContent = text; $("userMsg").className = err ? "err" : "muted"; }

async function refreshUsers() {
  const { users } = await api("/users");
  const tbody = $("users");
  tbody.replaceChildren();
  $("userCount").textContent = users.length ? "(" + users.length + ")" : "";
  show($("noUsers"), users.length === 0);
  for (const u of users) {
    const reset = el("button", { className: "btn ghost sm", textContent: "重置 Token" });
    reset.onclick = async () => {
      if (!confirm("重置 " + u.name + " 的 Token？旧 Token 立即失效，需要更新 MCP 配置。")) return;
      try { const r = await api("/users/" + encodeURIComponent(u.name) + "/token", { method: "POST" }); showToken(u.name, r.token); }
      catch (e) { setUserMsg(e.message, true); }
    };
    const del = el("button", { className: "btn danger sm", textContent: "删除" });
    del.onclick = async () => {
      if (!confirm("删除用户 " + u.name + "？其 " + u.shares + " 个分享会一并删除，链接立即失效。")) return;
      try { await api("/users/" + encodeURIComponent(u.name), { method: "DELETE" }); $("tokenBox").replaceChildren(); show($("tokenBox"), false); refreshUsers(); refresh(); }
      catch (e) { setUserMsg(e.message, true); }
    };
    tbody.append(el("tr", {},
      el("td", { className: "t" }, el("code", { textContent: u.name })),
      el("td", { className: "n", textContent: String(u.shares) }),
      el("td", { className: "n", textContent: new Date(u.created_at).toLocaleDateString() }),
      el("td", { className: "a" }, reset, " ", del)));
  }
}

async function enter() {
  try {
    me = token ? await api("/me") : null;
    if (!me) throw Object.assign(new Error(""), { status: 0 });
    $("who").textContent = me.admin ? "管理员" : "用户 " + me.user;
    $("listTitle").textContent = me.admin ? "全部分享" : "我的分享";
    show($("usersPanel"), me.admin);
    $("userPattern").textContent = location.origin + "/<用户名>/share/<id>";
    if (me.admin) await refreshUsers();
    await refresh();
    show($("login"), false); show($("main"), true); show($("logout"), true);
  } catch (e) {
    me = null; $("who").textContent = "";
    show($("login"), true); show($("main"), false); show($("logout"), false);
    if (token) $("loginMsg").textContent = e.status === 401 ? "Token 不正确" : e.message;
  }
}

function setMsg(text, err) { $("msg").textContent = text; $("msg").className = err ? "err" : "muted"; if (err) $("result").replaceChildren(); }

function pick(file) { picked = file; $("drop").textContent = file ? file.name + " · " + fmtSize(file.size) : "拖拽文件到这里，或点击选择"; }

document.addEventListener("DOMContentLoaded", () => {
  $("loginBtn").onclick = () => { token = $("token").value.trim(); localStorage.setItem(KEY, token); enter(); };
  $("token").onkeydown = (e) => { if (e.key === "Enter") $("loginBtn").click(); };
  $("logout").onclick = () => {
    localStorage.removeItem(KEY); token = ""; $("token").value = ""; $("loginMsg").textContent = "";
    pick(null); $("file").value = ""; $("content").value = ""; $("filename").value = ""; $("title").value = "";
    setMsg(""); $("result").replaceChildren(); $("result").style.display = "none";
    $("tokenBox").replaceChildren(); show($("tokenBox"), false); $("users").replaceChildren(); $("list").replaceChildren();
    enter();
  };
  for (const b of document.querySelectorAll(".tabs button")) {
    b.onclick = () => {
      tab = b.dataset.tab;
      for (const o of document.querySelectorAll(".tabs button")) o.classList.toggle("on", o === b);
      show($("tab-file"), tab === "file"); show($("tab-text"), tab === "text");
    };
  }
  const drop = $("drop");
  drop.onclick = () => $("file").click();
  $("file").onchange = () => pick($("file").files[0] || null);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); pick(e.dataTransfer.files[0] || null); };

  $("addUser").onclick = async () => {
    const name = $("newUser").value.trim();
    if (!name) return setUserMsg("请输入用户名", true);
    try {
      const u = await api("/users", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
      setUserMsg(""); $("newUser").value = "";
      showToken(u.name, u.token);
      refreshUsers();
    } catch (e) { setUserMsg(e.message, true); }
  };
  $("newUser").onkeydown = (e) => { if (e.key === "Enter") $("addUser").click(); };

  const expiry = expiryPicker("expires");
  $("expiresBox").append(expiry);

  $("submit").onclick = async () => {
    const title = $("title").value.trim();
    let expires;
    try { expires = expiry.value(); } catch (e) { return setMsg(e.message, true); }
    let opts;
    if (tab === "file") {
      if (!picked) return setMsg("请选择文件", true);
      const fd = new FormData();
      fd.append("file", picked);
      if (title) fd.append("title", title);
      for (const [k, v] of Object.entries(expires)) fd.append(k, v);
      opts = { method: "POST", body: fd };
    } else {
      const filename = $("filename").value.trim() || "untitled.md";
      const content = $("content").value;
      if (!content) return setMsg("内容为空", true);
      opts = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filename, content, title: title || undefined, ...expires }) };
    }
    setMsg("上传中…");
    try {
      const s = await api("/shares", opts);
      setMsg("");
      const r = $("result");
      const cp = el("button", { className: "btn sm", textContent: "复制" });
      cp.onclick = () => copy(s.url, cp);
      r.replaceChildren(el("a", { href: s.url, target: "_blank", rel: "noreferrer", textContent: s.url }), " ", cp,
        el("span", { className: "muted", textContent: " · " + (s.expires_at ? expiryText(s) + " 过期" : "永久有效") }));
      r.style.display = "block";
      pick(null); $("file").value = ""; $("content").value = ""; $("title").value = "";
      refresh();
    } catch (e) { setMsg("失败：" + e.message, true); }
  };
  enter();
});
})();
`;
