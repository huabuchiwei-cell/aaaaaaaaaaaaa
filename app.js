"use strict";

/* =========================================================
 * 課題ボード
 *  - 掲示板: 誰でも投稿でき、全員に公開（共有モード時）
 *  - カードは指/マウスでドラッグ配置（配置は個人ごとに保存）
 *  - 個人の時間割 + 「どの時限までに」「期限」付きの課題
 *  - 分類（期限内提出 / 遅延提出 / 未提出）を条件付きで編集可能
 * ========================================================= */

const CFG = window.APP_CONFIG || { API_BASE: "", POLL_SECONDS: 15 };

/* ---------------- ユーティリティ ---------------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtDate = (iso) => {
  if (!iso) return "なし";
  const d = new Date(iso);
  if (isNaN(d)) return "なし";
  const w = "日月火水木金土"[d.getDay()];
  return `${d.getMonth() + 1}/${d.getDate()}(${w}) ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
// datetime-local 入力値 <-> ISO文字列
const toLocalInput = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);

/* ---------------- 保存先アダプタ ----------------
 * LocalAdapter : localStorage（GitHub Pages 単体用）
 * ApiAdapter   : Cloudflare Worker + D1（全員で共有）
 * どちらも同じメソッドを持つので、config.js の切り替えだけで移行できる。
 */
class LocalAdapter {
  label = "ローカル保存";
  async listPosts() {
    return JSON.parse(localStorage.getItem("kb_posts") || "[]");
  }
  async createPost(post) {
    const posts = await this.listPosts();
    posts.unshift(post);
    localStorage.setItem("kb_posts", JSON.stringify(posts));
    return post;
  }
  async deletePost(id, authorId) {
    const posts = (await this.listPosts()).filter((p) => !(p.id === id && p.authorId === authorId));
    localStorage.setItem("kb_posts", JSON.stringify(posts));
  }
  async loadUser(userId) {
    return JSON.parse(localStorage.getItem("kb_user_" + userId) || "null");
  }
  async saveUser(userId, data) {
    localStorage.setItem("kb_user_" + userId, JSON.stringify(data));
  }
}

class ApiAdapter {
  label = "共有モード";
  constructor(base) {
    this.base = base.replace(/\/$/, "");
  }
  async req(path, opts = {}) {
    const res = await fetch(this.base + path, {
      ...opts,
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    });
    if (!res.ok) throw new Error(`API ${res.status}: ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  }
  listPosts() { return this.req("/api/posts"); }
  createPost(post) { return this.req("/api/posts", { method: "POST", body: JSON.stringify(post) }); }
  deletePost(id, authorId) {
    return this.req(`/api/posts/${encodeURIComponent(id)}?authorId=${encodeURIComponent(authorId)}`, { method: "DELETE" });
  }
  async loadUser(userId) {
    const r = await this.req(`/api/users/${encodeURIComponent(userId)}`);
    return r ? r.data : null;
  }
  saveUser(userId, data) {
    return this.req(`/api/users/${encodeURIComponent(userId)}`, { method: "PUT", body: JSON.stringify({ data }) });
  }
}

const store = CFG.API_BASE ? new ApiAdapter(CFG.API_BASE) : new LocalAdapter();

/* ---------------- 初期データ ---------------- */
const DEFAULT_CATEGORIES = () => [
  { id: "ontime", name: "期限内に提出", color: "#2e9d5b", cond: { submitted: "yes", timing: "ontime", overdue: "any", daysLeftMax: "", subject: "" } },
  { id: "late", name: "遅れて提出", color: "#e08a1e", cond: { submitted: "yes", timing: "late", overdue: "any", daysLeftMax: "", subject: "" } },
  { id: "notyet", name: "未提出", color: "#d64545", cond: { submitted: "no", timing: "any", overdue: "any", daysLeftMax: "", subject: "" } },
];

const DEFAULT_TIMETABLE = () => ({
  days: ["月", "火", "水", "木", "金"],
  periods: [
    { label: "1限", start: "08:50", end: "10:30" },
    { label: "2限", start: "10:40", end: "12:20" },
    { label: "3限", start: "13:10", end: "14:50" },
    { label: "4限", start: "15:00", end: "16:40" },
    { label: "5限", start: "16:50", end: "18:30" },
  ],
  cells: {}, // "日index-時限index": "科目名"
});

const DEFAULT_USER_DATA = () => ({
  version: 1,
  timetable: DEFAULT_TIMETABLE(),
  tasks: [],
  categories: DEFAULT_CATEGORIES(),
  boardLayout: {}, // postId: {x, y}
});

/* ---------------- 状態 ---------------- */
const state = {
  userId: localStorage.getItem("kb_userId"),
  userName: localStorage.getItem("kb_userName"),
  posts: [],
  data: null,
};
if (!state.userId) {
  state.userId = uid();
  localStorage.setItem("kb_userId", state.userId);
}

let saveTimer = null;
function saveUserData() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    store.saveUser(state.userId, state.data).catch((e) => console.error("保存に失敗", e));
  }, 400);
}

/* ---------------- 分類ロジック ---------------- */
// 上から順に条件を判定し、最初に一致した分類を返す（手動指定があればそれを優先）
function classify(task) {
  const cats = state.data.categories;
  if (task.manualCategory) {
    const m = cats.find((c) => c.id === task.manualCategory);
    if (m) return m;
  }
  const now = Date.now();
  const dl = task.deadline ? Date.parse(task.deadline) : null;
  const sub = task.submittedAt ? Date.parse(task.submittedAt) : null;

  for (const c of cats) {
    const k = c.cond || {};
    if (k.submitted === "yes" && !sub) continue;
    if (k.submitted === "no" && sub) continue;
    if (k.timing && k.timing !== "any") {
      if (!sub) continue;
      const late = dl != null && sub > dl;
      if (k.timing === "ontime" && late) continue;
      if (k.timing === "late" && !late) continue;
    }
    if (k.overdue && k.overdue !== "any") {
      if (dl == null) continue;
      const od = now > dl;
      if ((k.overdue === "yes") !== od) continue;
    }
    if (k.daysLeftMax !== "" && k.daysLeftMax != null) {
      if (dl == null) continue;
      const days = (dl - now) / 864e5;
      if (days < 0 || days > Number(k.daysLeftMax)) continue;
    }
    if (k.subject && !(task.subject || "").includes(k.subject)) continue;
    return c;
  }
  return { id: "_none", name: "未分類", color: "#8a8f99" };
}

/* ---------------- タブ ---------------- */
$$(".tabs button").forEach((b) =>
  b.addEventListener("click", () => {
    $$(".tabs button").forEach((x) => x.classList.toggle("active", x === b));
    $$(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + b.dataset.tab));
  })
);

/* ---------------- ユーザー名 ---------------- */
function askName(force = false) {
  if (state.userName && !force) return;
  const n = prompt("表示名を入力してください（投稿者名として公開されます）", state.userName || "");
  if (n && n.trim()) {
    state.userName = n.trim().slice(0, 30);
    localStorage.setItem("kb_userName", state.userName);
  }
  $("#userBtn").textContent = (state.userName || "名前未設定") + " さん";
}
$("#userBtn").addEventListener("click", () => askName(true));

/* =========================================================
 * 掲示板
 * ========================================================= */
const board = $("#board");

async function loadPosts() {
  try {
    state.posts = await store.listPosts();
    renderBoard();
  } catch (e) {
    console.error(e);
    alert("掲示板の読み込みに失敗しました: " + e.message);
  }
}

function defaultPos(i) {
  const cols = Math.max(1, Math.floor((board.parentElement.clientWidth - 20) / 240));
  return { x: 16 + (i % cols) * 240, y: 16 + Math.floor(i / cols) * 230 };
}

function renderBoard() {
  board.innerHTML = "";
  const layout = state.data.boardLayout;
  state.posts.forEach((p, i) => {
    const pos = layout[p.id] || defaultPos(i);
    const el = document.createElement("div");
    el.className = "card";
    el.style.left = pos.x + "px";
    el.style.top = pos.y + "px";
    el.dataset.id = p.id;
    const added = state.data.tasks.some((t) => t.sourcePostId === p.id);
    el.innerHTML = `
      <h3>${p.subject ? `<span class="subject-tag">${esc(p.subject)}</span>` : ""}${esc(p.title)}</h3>
      <div class="meta">期限: ${esc(fmtDate(p.deadline))}</div>
      ${p.body ? `<div class="body">${esc(p.body)}</div>` : ""}
      <div class="meta">${esc(p.author || "匿名")} ・ ${esc(fmtDate(p.createdAt))}</div>
      <div class="actions">
        <button data-act="add" ${added ? "disabled" : ""}>${added ? "追加済み" : "自分の課題に追加"}</button>
        ${p.authorId === state.userId ? '<button data-act="del" class="danger">削除</button>' : ""}
      </div>`;
    el.querySelector('[data-act="add"]').addEventListener("click", () => {
      openTaskDialog({
        title: p.title,
        subject: p.subject,
        deadline: p.deadline,
        memo: p.body,
        sourcePostId: p.id,
      });
    });
    const del = el.querySelector('[data-act="del"]');
    if (del)
      del.addEventListener("click", async () => {
        if (!confirm("この投稿を削除しますか？")) return;
        await store.deletePost(p.id, state.userId);
        loadPosts();
      });
    enableDrag(el, p.id);
    board.appendChild(el);
  });
  if (!state.posts.length) {
    board.innerHTML = '<p class="empty" style="padding:16px">まだ投稿がありません。「情報を投稿」から追加してください。</p>';
  }
}

// 指・マウス・ペン共通のドラッグ（Pointer Events）
function enableDrag(el, id) {
  let startX, startY, baseX, baseY, moved = false, active = false;
  el.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return; // ボタンはタップとして扱う
    active = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
    baseX = parseFloat(el.style.left);
    baseY = parseFloat(el.style.top);
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener("pointermove", (e) => {
    if (!active) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    el.classList.add("dragging");
    const maxX = board.clientWidth - el.offsetWidth;
    const maxY = board.clientHeight - el.offsetHeight;
    el.style.left = Math.min(maxX, Math.max(0, baseX + dx)) + "px";
    el.style.top = Math.min(maxY, Math.max(0, baseY + dy)) + "px";
  });
  const end = () => {
    if (!active) return;
    active = false;
    el.classList.remove("dragging");
    if (moved) {
      state.data.boardLayout[id] = { x: parseFloat(el.style.left), y: parseFloat(el.style.top) };
      // 動かしたカードを最前面に
      board.appendChild(el);
      saveUserData();
    }
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
}

$("#refreshBtn").addEventListener("click", loadPosts);
$("#resetLayoutBtn").addEventListener("click", () => {
  if (!confirm("カードの配置を初期状態に戻しますか？")) return;
  state.data.boardLayout = {};
  saveUserData();
  renderBoard();
});

$("#newPostBtn").addEventListener("click", () => {
  askName();
  $("#postForm").reset();
  $("#postDialog").showModal();
});
$("#postDialog").addEventListener("close", async () => {
  if ($("#postDialog").returnValue !== "ok") return;
  const f = $("#postForm");
  const post = {
    id: uid(),
    authorId: state.userId,
    author: state.userName || "匿名",
    title: f.title.value.trim(),
    subject: f.subject.value.trim(),
    deadline: fromLocalInput(f.deadline.value),
    body: f.body.value.trim(),
    createdAt: new Date().toISOString(),
  };
  if (!post.title) return;
  try {
    await store.createPost(post);
    loadPosts();
  } catch (e) {
    alert("投稿に失敗しました: " + e.message);
  }
});

/* =========================================================
 * 時間割
 * ========================================================= */
let ttEditing = false;

function subjects() {
  return [...new Set(Object.values(state.data.timetable.cells).filter(Boolean))];
}
function refreshSubjectList() {
  $("#subjectList").innerHTML = subjects().map((s) => `<option value="${esc(s)}">`).join("");
}

function renderTimetable() {
  const tt = state.data.timetable;
  const tbl = $("#timetable");
  let html = "<thead><tr><th></th>" + tt.days.map((d) => `<th>${esc(d)}</th>`).join("") + "</tr></thead><tbody>";
  tt.periods.forEach((p, pi) => {
    html += `<tr><th>${esc(p.label)}<br><span class="period-label">${esc(p.start)}〜${esc(p.end)}</span></th>`;
    tt.days.forEach((_, di) => {
      const key = `${di}-${pi}`;
      const subj = tt.cells[key] || "";
      if (ttEditing) {
        html += `<td><input data-key="${key}" value="${esc(subj)}" placeholder="科目"></td>`;
      } else {
        const tasks = state.data.tasks.filter((t) => t.slot && t.slot.day === di && t.slot.period === pi);
        const chips = tasks
          .map((t) => {
            const c = classify(t);
            return `<span class="chip" style="background:${esc(c.color)}" data-task="${esc(t.id)}" title="${esc(c.name)}">${esc(t.title)}</span>`;
          })
          .join("");
        html += `<td data-key="${key}"><div class="cell-subject">${esc(subj)}</div>${chips}</td>`;
      }
    });
    html += "</tr>";
  });
  tbl.innerHTML = html + "</tbody>";

  if (ttEditing) {
    $$("input[data-key]", tbl).forEach((inp) =>
      inp.addEventListener("input", () => {
        tt.cells[inp.dataset.key] = inp.value.trim();
        saveUserData();
        refreshSubjectList();
      })
    );
  } else {
    $$("td[data-key]", tbl).forEach((td) =>
      td.addEventListener("click", (e) => {
        const chip = e.target.closest(".chip");
        if (chip) {
          openTaskDialog(state.data.tasks.find((t) => t.id === chip.dataset.task));
          return;
        }
        const [di, pi] = td.dataset.key.split("-").map(Number);
        openTaskDialog({ subject: tt.cells[td.dataset.key] || "", slot: { day: di, period: pi } });
      })
    );
  }
}

function renderTtEditor() {
  const tt = state.data.timetable;
  const box = $("#ttEditor");
  const allDays = ["月", "火", "水", "木", "金", "土", "日"];
  box.innerHTML = `
    <div class="row"><strong>曜日:</strong>
      ${allDays.map((d) => `<label><input type="checkbox" value="${d}" ${tt.days.includes(d) ? "checked" : ""}> ${d}</label>`).join("")}
    </div>
    <div><strong>時限</strong></div>
    ${tt.periods
      .map(
        (p, i) => `<div class="row" data-i="${i}">
          <input data-f="label" value="${esc(p.label)}" style="width:80px">
          <input data-f="start" type="time" value="${esc(p.start)}"> 〜
          <input data-f="end" type="time" value="${esc(p.end)}">
          <button data-del="${i}" class="danger">削除</button>
        </div>`
      )
      .join("")}
    <div class="row"><button id="addPeriodBtn">＋ 時限を追加</button></div>`;

  // 曜日の変更（セルの対応がずれないよう、曜日名でセルを付け替える）
  $$('input[type=checkbox]', box).forEach((cb) =>
    cb.addEventListener("change", () => {
      const byName = {};
      tt.days.forEach((d, di) => tt.periods.forEach((_, pi) => (byName[`${d}-${pi}`] = tt.cells[`${di}-${pi}`])));
      const newDays = allDays.filter((d) => $(`input[value="${d}"]`, box).checked);
      if (!newDays.length) { cb.checked = true; return; }
      const cells = {};
      newDays.forEach((d, di) => tt.periods.forEach((_, pi) => { if (byName[`${d}-${pi}`]) cells[`${di}-${pi}`] = byName[`${d}-${pi}`]; }));
      // 課題の時限指定も付け替え
      state.data.tasks.forEach((t) => {
        if (!t.slot) return;
        const name = tt.days[t.slot.day];
        const ni = newDays.indexOf(name);
        t.slot = ni >= 0 ? { day: ni, period: t.slot.period } : null;
      });
      tt.days = newDays;
      tt.cells = cells;
      saveUserData();
      renderTimetable();
    })
  );
  $$(".row[data-i] input", box).forEach((inp) =>
    inp.addEventListener("input", () => {
      const i = Number(inp.closest(".row").dataset.i);
      tt.periods[i][inp.dataset.f] = inp.value;
      saveUserData();
      renderTimetable();
    })
  );
  $$("button[data-del]", box).forEach((b) =>
    b.addEventListener("click", () => {
      const i = Number(b.dataset.del);
      if (tt.periods.length <= 1) return;
      if (!confirm(`${tt.periods[i].label} を削除しますか？`)) return;
      // セルと課題の時限番号を詰める
      const cells = {};
      for (const [k, v] of Object.entries(tt.cells)) {
        const [di, pi] = k.split("-").map(Number);
        if (pi === i) continue;
        cells[`${di}-${pi > i ? pi - 1 : pi}`] = v;
      }
      tt.cells = cells;
      state.data.tasks.forEach((t) => {
        if (!t.slot) return;
        if (t.slot.period === i) t.slot = null;
        else if (t.slot.period > i) t.slot.period--;
      });
      tt.periods.splice(i, 1);
      saveUserData();
      renderTtEditor();
      renderTimetable();
    })
  );
  $("#addPeriodBtn").addEventListener("click", () => {
    tt.periods.push({ label: `${tt.periods.length + 1}限`, start: "", end: "" });
    saveUserData();
    renderTtEditor();
    renderTimetable();
  });
}

$("#editTtBtn").addEventListener("click", () => {
  ttEditing = !ttEditing;
  $("#editTtBtn").textContent = ttEditing ? "編集を終了" : "時間割を編集";
  $("#ttEditor").classList.toggle("hidden", !ttEditing);
  if (ttEditing) renderTtEditor();
  renderTimetable();
  renderTasks();
});

/* =========================================================
 * 課題
 * ========================================================= */
let editingTaskId = null;
let pendingSource = null;

function slotLabel(slot) {
  if (!slot) return "";
  const tt = state.data.timetable;
  const d = tt.days[slot.day];
  const p = tt.periods[slot.period];
  return d && p ? `${d}曜 ${p.label}まで` : "";
}

function openTaskDialog(task = {}) {
  const f = $("#taskForm");
  const tt = state.data.timetable;
  f.reset();
  editingTaskId = task.id || null;
  pendingSource = task.sourcePostId || null;
  $("#taskDialogTitle").textContent = editingTaskId ? "課題を編集" : "課題を追加";
  $("#deleteTaskBtn").classList.toggle("hidden", !editingTaskId);

  f.slotDay.innerHTML = '<option value="">曜日指定なし</option>' + tt.days.map((d, i) => `<option value="${i}">${esc(d)}曜</option>`).join("");
  f.slotPeriod.innerHTML = '<option value="">時限指定なし</option>' + tt.periods.map((p, i) => `<option value="${i}">${esc(p.label)}（${esc(p.start)}〜）</option>`).join("");
  f.manualCategory.innerHTML =
    '<option value="">自動（条件で判定）</option>' + state.data.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("");

  f.title.value = task.title || "";
  f.subject.value = task.subject || "";
  f.slotDay.value = task.slot ? String(task.slot.day) : "";
  f.slotPeriod.value = task.slot ? String(task.slot.period) : "";
  f.deadline.value = toLocalInput(task.deadline);
  // 提出日時は入力した日時をデフォルトにする（提出済みならその日時）
  f.isSubmitted.checked = !!task.submittedAt;
  f.submittedAt.value = toLocalInput(task.submittedAt || new Date().toISOString());
  f.submittedAt.disabled = !f.isSubmitted.checked;
  f.manualCategory.value = task.manualCategory || "";
  f.memo.value = task.memo || "";
  $("#taskDialog").showModal();
}

$("#submitNowBtn").addEventListener("click", () => {
  const f = $("#taskForm");
  f.submittedAt.value = toLocalInput(new Date().toISOString());
  f.isSubmitted.checked = true;
  f.submittedAt.disabled = false;
});
$("#taskForm").isSubmitted.addEventListener("change", (e) => {
  const f = $("#taskForm");
  f.submittedAt.disabled = !e.target.checked;
  if (e.target.checked && !f.submittedAt.value) f.submittedAt.value = toLocalInput(new Date().toISOString());
});

$("#deleteTaskBtn").addEventListener("click", () => {
  if (!editingTaskId || !confirm("この課題を削除しますか？")) return;
  state.data.tasks = state.data.tasks.filter((t) => t.id !== editingTaskId);
  $("#taskDialog").close("deleted");
  saveUserData();
  renderAll();
});

$("#taskDialog").addEventListener("close", () => {
  if ($("#taskDialog").returnValue !== "ok") return;
  const f = $("#taskForm");
  const slot =
    f.slotDay.value !== "" && f.slotPeriod.value !== "" ? { day: Number(f.slotDay.value), period: Number(f.slotPeriod.value) } : null;
  const values = {
    title: f.title.value.trim(),
    subject: f.subject.value.trim(),
    slot,
    deadline: fromLocalInput(f.deadline.value),
    submittedAt: f.isSubmitted.checked ? fromLocalInput(f.submittedAt.value) || new Date().toISOString() : null,
    manualCategory: f.manualCategory.value || null,
    memo: f.memo.value.trim(),
  };
  if (!values.title) return;
  if (editingTaskId) {
    Object.assign(state.data.tasks.find((t) => t.id === editingTaskId), values);
  } else {
    state.data.tasks.push({ id: uid(), createdAt: new Date().toISOString(), sourcePostId: pendingSource, ...values });
  }
  saveUserData();
  renderAll();
});

$("#newTaskBtn").addEventListener("click", () => openTaskDialog());
$("#taskSort").addEventListener("change", renderTasks);

function renderTasks() {
  const sort = $("#taskSort").value;
  const tasks = [...state.data.tasks].sort((a, b) =>
    sort === "deadline"
      ? (Date.parse(a.deadline) || Infinity) - (Date.parse(b.deadline) || Infinity)
      : Date.parse(a.createdAt) - Date.parse(b.createdAt)
  );
  const groups = new Map(state.data.categories.map((c) => [c.id, { cat: c, items: [] }]));
  for (const t of tasks) {
    const c = classify(t);
    if (!groups.has(c.id)) groups.set(c.id, { cat: c, items: [] });
    groups.get(c.id).items.push(t);
  }
  const box = $("#taskGroups");
  box.innerHTML = "";
  for (const { cat, items } of groups.values()) {
    const g = document.createElement("div");
    g.className = "group";
    g.innerHTML =
      `<h2><span class="dot" style="background:${esc(cat.color)}"></span>${esc(cat.name)}（${items.length}）</h2>` +
      (items.length
        ? items
            .map(
              (t) => `<div class="task" data-id="${esc(t.id)}" style="border-left-color:${esc(cat.color)}">
                <div>
                  <div class="title">${t.subject ? `<span class="subject-tag">${esc(t.subject)}</span>` : ""}${esc(t.title)}</div>
                  <div class="info">期限: ${esc(fmtDate(t.deadline))}${t.slot ? " ／ " + esc(slotLabel(t.slot)) : ""}${
                    t.submittedAt ? " ／ 提出: " + esc(fmtDate(t.submittedAt)) : ""
                  }</div>
                </div>
                ${t.submittedAt ? "" : '<button data-submit>提出した</button>'}
              </div>`
            )
            .join("")
        : '<p class="empty">該当する課題はありません</p>');
    box.appendChild(g);
  }
  $$(".task", box).forEach((el) =>
    el.addEventListener("click", (e) => {
      const t = state.data.tasks.find((x) => x.id === el.dataset.id);
      if (e.target.closest("[data-submit]")) {
        t.submittedAt = new Date().toISOString();
        saveUserData();
        renderAll();
        return;
      }
      openTaskDialog(t);
    })
  );
}

/* =========================================================
 * 分類設定
 * ========================================================= */
function renderCategories() {
  const box = $("#catList");
  const cats = state.data.categories;
  box.innerHTML = cats
    .map(
      (c, i) => `<div class="cat" data-i="${i}">
      <div class="row">
        <input type="color" data-f="color" value="${esc(c.color)}">
        <input data-f="name" value="${esc(c.name)}" maxlength="30">
        <button data-move="-1" ${i === 0 ? "disabled" : ""}>↑</button>
        <button data-move="1" ${i === cats.length - 1 ? "disabled" : ""}>↓</button>
        <button data-del class="danger">削除</button>
      </div>
      <div class="row">
        <label>提出
          <select data-c="submitted">
            <option value="any">問わない</option><option value="yes">提出済み</option><option value="no">未提出</option>
          </select></label>
        <label>提出タイミング
          <select data-c="timing">
            <option value="any">問わない</option><option value="ontime">期限内</option><option value="late">期限後</option>
          </select></label>
        <label>期限
          <select data-c="overdue">
            <option value="any">問わない</option><option value="no">期限前</option><option value="yes">期限切れ</option>
          </select></label>
        <label>残り<input type="number" min="0" step="1" data-c="daysLeftMax" value="${esc(c.cond.daysLeftMax ?? "")}" placeholder="—">日以内</label>
        <label>科目に<input data-c="subject" value="${esc(c.cond.subject || "")}" placeholder="（任意）" style="width:100px">を含む</label>
      </div>
    </div>`
    )
    .join("");

  $$(".cat", box).forEach((el) => {
    const c = cats[Number(el.dataset.i)];
    $$("select[data-c]", el).forEach((s) => (s.value = c.cond[s.dataset.c] || "any"));
    const onChange = () => {
      saveUserData();
      renderTasks();
      renderTimetable();
    };
    $$("[data-f]", el).forEach((inp) => inp.addEventListener("input", () => { c[inp.dataset.f] = inp.value; onChange(); }));
    $$("[data-c]", el).forEach((inp) => inp.addEventListener("input", () => { c.cond[inp.dataset.c] = inp.value; onChange(); }));
    $$("[data-move]", el).forEach((b) =>
      b.addEventListener("click", () => {
        const i = Number(el.dataset.i);
        const j = i + Number(b.dataset.move);
        [cats[i], cats[j]] = [cats[j], cats[i]];
        saveUserData();
        renderAll();
      })
    );
    $("[data-del]", el).addEventListener("click", () => {
      if (!confirm(`分類「${c.name}」を削除しますか？`)) return;
      cats.splice(Number(el.dataset.i), 1);
      state.data.tasks.forEach((t) => { if (t.manualCategory === c.id) t.manualCategory = null; });
      saveUserData();
      renderAll();
    });
  });
}

$("#addCatBtn").addEventListener("click", () => {
  state.data.categories.push({
    id: uid(),
    name: "新しい分類",
    color: "#5b6ee1",
    cond: { submitted: "any", timing: "any", overdue: "any", daysLeftMax: "", subject: "" },
  });
  saveUserData();
  renderAll();
});
$("#resetCatBtn").addEventListener("click", () => {
  if (!confirm("分類を初期設定（期限内に提出／遅れて提出／未提出）に戻しますか？")) return;
  state.data.categories = DEFAULT_CATEGORIES();
  state.data.tasks.forEach((t) => (t.manualCategory = null));
  saveUserData();
  renderAll();
});

/* =========================================================
 * 提出率
 * ========================================================= */
// 対象 = 提出済み、または期限が過ぎた課題（期限前の未提出は数えない）
function isCounted(t, now = Date.now()) {
  if (t.submittedAt) return true;
  const dl = Date.parse(t.deadline);
  return !isNaN(dl) && dl < now;
}
function rateOf(tasks) {
  const target = tasks.filter((t) => isCounted(t));
  const done = target.filter((t) => t.submittedAt).length;
  return { done, total: target.length, rate: target.length ? done / target.length : null };
}
const pctText = (r) => (r == null ? "—" : Math.round(r * 100) + "%");

// 月曜はじまりの週の開始日（0時）
function weekStart(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

function renderStats() {
  const tasks = state.data.tasks;
  const all = rateOf(tasks);
  const late = tasks.filter((t) => t.submittedAt && t.deadline && Date.parse(t.submittedAt) > Date.parse(t.deadline)).length;
  $("#overallRate").textContent = pctText(all.rate);
  $("#overallDetail").textContent = all.total
    ? `対象 ${all.total}件中 ${all.done}件提出（うち遅れて提出 ${late}件）／ 未提出 ${all.total - all.done}件`
    : "まだ集計できる課題がありません";

  // 教科ごと
  const bySubj = new Map();
  for (const t of tasks) {
    const s = t.subject || "（教科なし）";
    if (!bySubj.has(s)) bySubj.set(s, []);
    bySubj.get(s).push(t);
  }
  const rows = [...bySubj.entries()]
    .map(([s, ts]) => ({ s, ...rateOf(ts) }))
    .filter((r) => r.total > 0)
    .sort((a, b) => a.rate - b.rate || b.total - a.total); // 提出率が低い教科を上に
  $("#subjectRates").innerHTML = rows.length
    ? rows
        .map(
          (r) => `<div class="subj-row">
            <div class="subj-head"><span>${esc(r.s)}</span>
              <span class="pct">${pctText(r.rate)}<span class="cnt">${r.done}/${r.total}</span></span></div>
            <div class="bar"><span style="width:${Math.round(r.rate * 100)}%"></span></div>
          </div>`
        )
        .join("")
    : '<p class="empty">まだ集計できる課題がありません</p>';

  renderWeeklyChart(tasks);
}

function renderWeeklyChart(tasks) {
  // 期限がある課題を期限日の週ごとに集計。直近8週（今週まで）を表示
  const WEEKS = 8;
  const thisWeek = weekStart(new Date());
  const weeks = [];
  for (let i = WEEKS - 1; i >= 0; i--) {
    const s = new Date(thisWeek);
    s.setDate(s.getDate() - i * 7);
    weeks.push({ start: s, tasks: [] });
  }
  for (const t of tasks) {
    const dl = Date.parse(t.deadline);
    if (isNaN(dl)) continue;
    const ws = weekStart(new Date(dl)).getTime();
    const w = weeks.find((x) => x.start.getTime() === ws);
    if (w) w.tasks.push(t);
  }
  const data = weeks.map((w) => ({ label: `${w.start.getMonth() + 1}/${w.start.getDate()}`, ...rateOf(w.tasks) }));

  const W = 560, H = 260, L = 40, R = 16, T = 20, B = 36;
  const x = (i) => L + (i * (W - L - R)) / (WEEKS - 1);
  const y = (r) => T + (1 - r) * (H - T - B);
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="週ごとの提出率の推移">`;
  for (const g of [0, 0.25, 0.5, 0.75, 1]) {
    svg += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(g)}" y2="${y(g)}"/>`;
    svg += `<text class="axis" x="${L - 6}" y="${y(g) + 4}" text-anchor="end">${g * 100}%</text>`;
  }
  data.forEach((d, i) => {
    svg += `<text class="axis" x="${x(i)}" y="${H - 14}" text-anchor="middle">${d.label}〜</text>`;
  });
  // 課題のない週は線を途切れさせる
  let path = "", pen = false;
  data.forEach((d, i) => {
    if (d.rate == null) { pen = false; return; }
    path += `${pen ? "L" : "M"}${x(i)},${y(d.rate)}`;
    pen = true;
  });
  if (path) svg += `<path class="line" d="${path}"/>`;
  data.forEach((d, i) => {
    if (d.rate == null) return;
    svg += `<circle class="pt" cx="${x(i)}" cy="${y(d.rate)}" r="4"><title>${d.label}〜 ${pctText(d.rate)}（${d.done}/${d.total}）</title></circle>`;
    svg += `<text class="val" x="${x(i)}" y="${y(d.rate) - 9}" text-anchor="middle">${pctText(d.rate)}</text>`;
  });
  svg += "</svg>";
  $("#weeklyChart").innerHTML = data.some((d) => d.rate != null)
    ? svg
    : '<p class="empty">直近8週に期限のある課題がまだありません</p>';
}

/* ---------------- 起動 ---------------- */
function renderAll() {
  renderStats();
  refreshSubjectList();
  renderTimetable();
  renderTasks();
  renderCategories();
  renderBoard();
}

(async function init() {
  $("#modeBadge").textContent = store.label;
  $("#userBtn").textContent = (state.userName || "名前未設定") + " さん";
  try {
    state.data = (await store.loadUser(state.userId)) || DEFAULT_USER_DATA();
  } catch (e) {
    console.error(e);
    state.data = DEFAULT_USER_DATA();
  }
  // 古いデータに足りない項目を補う
  const def = DEFAULT_USER_DATA();
  for (const k of Object.keys(def)) if (state.data[k] == null) state.data[k] = def[k];

  renderAll();
  await loadPosts();
  if (CFG.API_BASE && CFG.POLL_SECONDS > 0) {
    setInterval(() => {
      if (!document.querySelector(".card.dragging") && !document.querySelector("dialog[open]")) loadPosts();
    }, CFG.POLL_SECONDS * 1000);
  }
  // 期限切れ判定を最新に保つ
  setInterval(() => { renderTasks(); renderStats(); if (!ttEditing) renderTimetable(); }, 60 * 1000);
  // 未設定なら名前を尋ねる
  setTimeout(() => askName(), 300);
})();
