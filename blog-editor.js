/* ═══════════════════════════════════════════════════════════
   Blog editor (admin only)
   Writing, drafts, scheduling, images, version history and the
   post manager. Loaded by Blog.html after its main script, and
   uses db, esc, toast, loadPosts and initPollsInPost from there.
═══════════════════════════════════════════════════════════ */

const byId = id => document.getElementById(id);
const editorEl = byId('f-content-editor');

/* False until blog-tools-setup.sql has been run. Without it posts can still
   be written and published, but drafts, scheduling, pins and history are hidden. */
let workflowReady = false;

const editing = {
  id: null,          // null while the post has never been saved
  post: null,        // the saved row being edited
  images: [],        // public URLs, first one is the cover
  uploads: 0,
  baseline: '',      // what was last saved, to know if anything changed
  dateFilledIn: '',  // the date the form opened with
  range: null,       // last cursor position in the writing area
  figure: null,      // selected image
  session: 0,        // goes up each time the editor opens
};

async function checkWorkflow() {
  const { error } = await db.from('blog_posts').select('status,publish_at,pinned').limit(1);
  workflowReady = !error;
  document.body.classList.toggle('no-workflow', !workflowReady);
}

/* ═══════════ FORM ═══════════ */

function parseTags(raw) {
  const seen = new Set();
  return raw.split(',').map(t => t.trim()).filter(t => {
    const key = t.toLowerCase();
    if (!t || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function readForm() {
  return {
    title:   byId('f-title').value.trim(),
    excerpt: byId('f-excerpt').value.trim(),
    tags:    parseTags(byId('f-tags').value),
    content: getEditorHtml(),
    images:  [...editing.images],
    date:    byId('f-publish-at').value,
    pinned:  byId('f-pinned').checked,
  };
}

function fillForm(f) {
  byId('f-title').value      = f.title || '';
  byId('f-excerpt').value    = f.excerpt || '';
  byId('f-tags').value       = (f.tags || []).join(', ');
  byId('f-publish-at').value = f.date || '';
  byId('f-pinned').checked   = !!f.pinned;
  setEditorHtml(f.content || '');
  editing.images = [...(f.images || [])];
  renderPreviews();
  renderTagSuggestions();
  updateTitleCount();
  updatePublishButtons();
}

/* datetime-local fields hold local time without a zone */
function toLocalInput(date) {
  const p = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}

function formFromPost(p) {
  const html = /<[a-zA-Z][\s\S]*>/.test(p.content || '') ? p.content : esc(p.content || '').replace(/\n/g, '<br>');
  const dated = p.publish_at || postStatus(p) !== 'draft';
  return { title: p.title, excerpt: p.excerpt, tags: p.tags, images: p.images, pinned: p.pinned,
           content: html, date: dated ? toLocalInput(postDate(p)) : '' };
}

function hasUnsavedChanges() { return JSON.stringify(readForm()) !== editing.baseline; }

function updateTitleCount() { byId('title-chars').textContent = (100 - byId('f-title').value.length) + ' left'; }

function updatePublishButtons() {
  const status = editing.post ? postStatus(editing.post) : 'draft';
  const date   = byId('f-publish-at').value;
  const later  = date && new Date(date) > new Date();
  const live   = editing.post && status !== 'draft';
  byId('post-modal-title').textContent = editing.id ? 'Edit Post' : 'New Post';
  byId('publish-btn').textContent = later ? (status === 'scheduled' ? 'Update schedule ✓' : 'Schedule ✓') : (status === 'published' && live ? 'Update ✓' : 'Publish ✓');
  byId('draft-btn').textContent   = live ? 'Move to drafts' : 'Save draft';
  const badge = byId('post-status');
  badge.className = 'status-badge needs-workflow ' + status;
  badge.textContent = editing.post ? status : 'new';
  byId('history-btn').style.display = editing.id ? '' : 'none';
  byId('publish-hint').textContent = later
    ? 'Goes live by itself on ' + formatDateTime(new Date(date)) + '.'
    : 'Leave empty to publish straight away. Pick a future time to schedule.';
}

function formatDateTime(d) {
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/* ═══════════ OPEN AND CLOSE ═══════════ */

function openPostModal(editId = null) {
  if (!isAdmin) return;
  const post = editId ? (window._cachedPosts || []).find(p => p.id === editId) : null;
  if (editId && !post) { toast('Could not find that post'); return; }

  editing.session++;
  editing.id = editId;
  editing.post = post;
  editing.range = null;
  selectFigure(null);
  byId('restore-bar').classList.remove('open');
  switchEditorTab('write');
  fillForm(post ? formFromPost(post) : {});
  editing.dateFilledIn = byId('f-publish-at').value;
  editing.baseline = JSON.stringify(readForm());

  const saved = readAutosave();
  if (saved) {
    const { at, ...form } = saved;
    if (JSON.stringify(form) === editing.baseline) clearAutosave();
    else if (post) {
      byId('restore-text').textContent = 'You have unsaved changes to this post' + (at ? ' from ' + formatDateTime(new Date(at)) : '') + '.';
      byId('restore-bar').classList.add('open');
    } else {
      fillForm(form);
      toast('Unsaved post restored ✓');
    }
  }
  byId('post-modal').classList.add('open');
  setTimeout(() => byId('f-title').focus(), 80);
}

function openEditModal(id) { closeManager(); openPostModal(id); }

function closePostModal() {
  if (!byId('post-modal').classList.contains('open')) return;
  if (hasUnsavedChanges()) { autosave(); toast('Unsaved changes kept on this device'); }
  clearTimeout(autosaveTimer);
  byId('post-modal').classList.remove('open');
  editing.id = editing.post = null;
}

/* ═══════════ AUTOSAVE (this device only) ═══════════ */

let autosaveTimer;
function autosaveKey() { return 'blog_autosave_' + (editing.id || 'new'); }

function readAutosave() {
  try {
    const raw = localStorage.getItem(autosaveKey());
    if (raw) return JSON.parse(raw);
    if (editing.id) return null;
    // Unsaved post left behind by the previous version of this editor
    const content = localStorage.getItem('blog_draft_content'), title = localStorage.getItem('blog_draft_title');
    return content || title ? { title: title || '', excerpt: '', tags: [], content: content || '', images: [], date: '', pinned: false } : null;
  } catch { return null; }
}

function clearAutosave() {
  clearTimeout(autosaveTimer);
  localStorage.removeItem(autosaveKey());
  if (!editing.id) { localStorage.removeItem('blog_draft_content'); localStorage.removeItem('blog_draft_title'); }
}

function autosave() {
  clearTimeout(autosaveTimer);
  if (!hasUnsavedChanges()) return;
  try {
    localStorage.setItem(autosaveKey(), JSON.stringify({ ...readForm(), at: Date.now() }));
    const ind = byId('draft-indicator');
    ind.classList.add('show');
    setTimeout(() => ind.classList.remove('show'), 1800);
  } catch { toast('This device is out of space. Save a draft to keep your work'); }
}

function formChanged() {
  // Typing over the restore offer would replace the copy it offers, so wait for an answer
  if (byId('restore-bar').classList.contains('open')) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(autosave, 800);
}

function restoreAutosave() {
  const saved = readAutosave();
  if (saved) { const { at, ...form } = saved; fillForm(form); }
  byId('restore-bar').classList.remove('open');
}
function discardAutosave() {
  clearAutosave();
  byId('restore-bar').classList.remove('open');
  formChanged();
}

function clearDraft() {
  if (!confirm(editing.id ? 'Undo everything since the last save?' : 'Clear this post and start again?')) return;
  clearAutosave();
  byId('restore-bar').classList.remove('open');
  fillForm(editing.post ? formFromPost(editing.post) : {});
}

window.addEventListener('beforeunload', () => {
  if (byId('post-modal').classList.contains('open') && !byId('restore-bar').classList.contains('open')) autosave();
});

/* ═══════════ SAVE ═══════════ */

async function savePost(mode) {
  if (editing.uploads) { toast('Wait for the images to finish uploading'); return; }
  if (byId('html-pane').classList.contains('open')) switchEditorTab('write');
  const form = readForm();
  if (!form.title && mode === 'draft') form.title = 'Untitled draft';
  if (!form.title) { toast('Add a title first!'); return; }
  if (mode === 'publish' && editorIsEmpty()) { toast('Post needs some content!'); return; }

  const wasLive = editing.post && postStatus(editing.post) !== 'draft';
  const row = { title: form.title, content: form.content, tags: form.tags, images: form.images, excerpt: form.excerpt || null };
  if (workflowReady) {
    row.pinned = form.pinned;
    row.status = mode === 'draft' ? 'draft' : 'published';
    if (form.date !== editing.dateFilledIn || !editing.id) row.publish_at = form.date ? new Date(form.date).toISOString() : null;
    // With no date given, a post readers have already seen keeps its date and anything else goes out now
    const seen = editing.post && postStatus(editing.post) === 'published';
    if (seen && !row.publish_at && (mode === 'draft' || !form.date)) row.publish_at = postDate(editing.post).toISOString();
    else if (!form.date && mode === 'publish') row.publish_at = new Date().toISOString();
  }

  const buttons = [byId('publish-btn'), byId('draft-btn')];
  buttons.forEach(b => { b.disabled = true; });
  byId(mode === 'draft' ? 'draft-btn' : 'publish-btn').textContent = 'Saving...';
  try {
    const query = editing.id ? db.from('blog_posts').update(row).eq('id', editing.id) : db.from('blog_posts').insert([row]);
    const { data, error } = await query.select().single();
    if (error) throw error;
    clearAutosave();
    editing.id = data.id;
    editing.post = data;
    if (mode === 'draft') {
      // Stay in the editor, and keep anything typed while the save was running
      if (!byId('f-title').value.trim()) byId('f-title').value = data.title;
      byId('restore-bar').classList.remove('open');
      editing.dateFilledIn = data.publish_at ? toLocalInput(postDate(data)) : '';
      if (byId('f-publish-at').value === form.date) byId('f-publish-at').value = editing.dateFilledIn;
      editing.baseline = JSON.stringify({ ...form, date: editing.dateFilledIn });
      toast(wasLive ? 'Moved to drafts. Readers can no longer see it' : 'Draft saved ✓');
    } else {
      const status = postStatus(data);
      toast(status === 'scheduled' ? 'Scheduled for ' + formatDateTime(postDate(data)) + ' ✓' : wasLive ? 'Post updated ✓' : 'Post published ✓');
      editing.baseline = JSON.stringify(readForm());
      closePostModal();
      currentPage = 1;
    }
    await loadPosts();
  } catch (err) {
    autosave();
    toast('Not saved: ' + err.message);
  } finally {
    buttons.forEach(b => { b.disabled = false; });
    updatePublishButtons();
  }
}

async function deletePost(id) {
  if (!confirm('Delete this post permanently? Its comments go too.')) return;
  const { error } = await db.from('blog_posts').delete().eq('id', id);
  if (error) { toast('Delete failed: ' + error.message); return; }
  localStorage.removeItem('blog_autosave_' + id);
  toast('Post deleted');
  await loadPosts();
  renderManager();
}

/* ═══════════ WRITING AREA ═══════════ */

document.execCommand('defaultParagraphSeparator', false, 'p');

function setEditorHtml(html) {
  editorEl.innerHTML = html || '<p><br></p>';
  selectFigure(null);
  editorUpdated();
}

function getEditorHtml() {
  const copy = editorEl.cloneNode(true);
  copy.querySelectorAll('.is-selected').forEach(el => el.classList.remove('is-selected'));
  copy.querySelectorAll('code[style]').forEach(el => el.removeAttribute('style'));   // added by the browser
  // The browser also copies the editor's own text sizes onto what it inserts or joins together
  copy.querySelectorAll('[style*="rem"]').forEach(el => {
    if (/^(1|1\.1|1\.35|1\.7|0\.9|0\.92)rem$/.test(el.style.fontSize)) el.style.removeProperty('font-size');
    if (el.getAttribute('style')) return;
    el.removeAttribute('style');
    if (el.tagName === 'SPAN' && !el.attributes.length) el.replaceWith(...el.childNodes);
  });
  // Typing leaves fixed-width spaces around formatting, which would stop lines from wrapping there
  const html = copy.innerHTML.trim()
    .replace(/(?<!\s|&nbsp;|<(?:p|li|td|th|div|h\d)>)&nbsp;(?!\s|&nbsp;|<\/(?:p|li|td|th|div|h\d)>)/g, ' ');
  return html === '<p><br></p>' || html === '<br>' ? '' : html;
}

function editorIsEmpty() {
  return !editorEl.textContent.trim() && !editorEl.querySelector('img,iframe,hr,table,ul,ol,pre,blockquote,.callout,.poll-embed');
}

function editorUpdated() {
  editorEl.classList.toggle('is-empty', editorIsEmpty());
  updateWordCount();
}

function updateWordCount() {
  const words = countWords(editorEl.innerHTML);
  byId('word-count').textContent = `${words} word${words !== 1 ? 's' : ''} · ${readingTime(editorEl.innerHTML)}`;
}

function editorChanged() { editorUpdated(); formChanged(); }

/* Put the cursor back where it was before a button or dialog took focus */
function focusEditor() {
  editorEl.focus();
  const sel = window.getSelection();
  let range = editing.range;
  if (!range || !editorEl.contains(range.commonAncestorContainer)) {
    range = document.createRange();
    range.selectNodeContents(editorEl.lastElementChild || editorEl);
    range.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

function insertEditorHtml(html) {
  focusEditor();
  document.execCommand('insertHTML', false, html);
  editorChanged();
}

function placeCursorIn(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function closestInEditor(selector) {
  const node = window.getSelection().anchorNode;
  const el = node && (node.nodeType === 1 ? node : node.parentElement);
  const hit = el && el.closest(selector);
  return hit && hit !== editorEl && editorEl.contains(hit) ? hit : null;
}

/* Browsers put a new list inside the paragraph it started in, which is not valid HTML. Move it out. */
function liftLists() {
  const sel = window.getSelection(), { anchorNode, anchorOffset, focusNode, focusOffset } = sel;
  const nested = editorEl.querySelectorAll('p > ul, p > ol');
  if (!nested.length) return;
  nested.forEach(list => {
    const p = list.parentNode;
    if (!p || p.nodeName !== 'P') return;
    [...p.childNodes].forEach(n => { if (n.nodeName === 'BR') n.remove(); });
    p.replaceWith(...p.childNodes);
  });
  if (editorEl.contains(anchorNode) && editorEl.contains(focusNode)) sel.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
}

function fmt(cmd) { focusEditor(); document.execCommand(cmd, false, null); liftLists(); editorChanged(); }
function fmtBlock(tag) { if (!tag) return; focusEditor(); document.execCommand('formatBlock', false, tag); editorChanged(); }
function applyTextColor(color) {
  byId('color-swatch').style.background = color;
  focusEditor();
  document.execCommand('foreColor', false, color);
  editorChanged();
}

function insertHR() { insertEditorHtml('<hr><p><br></p>'); }
function insertInlineCode() {
  focusEditor();
  insertEditorHtml(`<code>${esc(window.getSelection().toString() || 'code')}</code>&nbsp;`);
}
function insertCallout(type) {
  const icons  = { info: 'ℹ️', tip: '✅', warn: '⚠️' };
  const labels = { info: 'Add your info here...', tip: 'Add your tip here...', warn: 'Add your warning here...' };
  insertEditorHtml(`<div class="callout callout-${type}"><span class="callout-icon">${icons[type]}</span><p>${labels[type]}</p></div><p><br></p>`);
}
function insertTable() {
  const row = tag => '<tr>' + `<${tag}><br></${tag}>`.repeat(3) + '</tr>';
  insertEditorHtml(`<table class="post-table"><tbody>${row('th')}${row('td')}${row('td')}</tbody></table><p><br></p>`);
}

/* ── Small dialog that replaces the browser's prompt boxes ── */
function askFields(heading, fields, okLabel = 'Insert') {
  return new Promise(resolve => {
    const dlg = document.createElement('dialog');
    dlg.className = 'field-dialog';
    dlg.innerHTML = `<form method="dialog"><h3 class="modal-heading">${esc(heading)}</h3>` +
      fields.map((f, i) => `<div class="form-row"><label for="ask-${i}">${esc(f.label)}</label>
        <input type="text" id="ask-${i}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}"></div>`).join('') +
      `<div class="modal-footer"><button type="button" class="btn-ghost" data-cancel>Cancel</button><button value="ok">${esc(okLabel)}</button></div></form>`;
    document.body.appendChild(dlg);
    dlg.querySelector('[data-cancel]').addEventListener('click', () => dlg.close(''));
    dlg.addEventListener('close', () => {
      const values = dlg.returnValue === 'ok' ? [...dlg.querySelectorAll('input')].map(i => i.value.trim()) : null;
      dlg.remove();
      resolve(values);
    });
    dlg.showModal();
  });
}

function safeUrl(raw) {
  const url = /^(https?:|mailto:|\/|#)/i.test(raw) ? raw : 'https://' + raw;
  return /^[a-z][a-z0-9+.-]*:(?!\/\/)/i.test(raw) && !/^mailto:/i.test(raw) ? '' : url;
}

async function insertLink() {
  focusEditor();
  const existing = closestInEditor('a');
  const selected = window.getSelection().toString();
  const answer = await askFields(existing ? 'Edit link' : 'Add link', [
    { label: 'Address', value: existing ? existing.getAttribute('href') : '', placeholder: 'https://...' },
    { label: 'Text', value: existing ? existing.textContent : selected, placeholder: 'What readers click' },
  ], 'Save link');
  if (!answer) return;
  const [raw, text] = answer;
  if (existing && !raw) { existing.replaceWith(...existing.childNodes); editorChanged(); return; }
  const url = raw && safeUrl(raw);
  if (!url) { toast('That address does not look right'); return; }
  if (existing) {
    existing.setAttribute('href', url);
    if (text && text !== existing.textContent) existing.textContent = text;
    editorChanged();
  } else if (selected && text === selected.trim()) {
    focusEditor();
    document.execCommand('createLink', false, url);   // keeps bold and other styling in the selection
    editorChanged();
  } else {
    insertEditorHtml(`<a href="${esc(url)}">${esc(text || url)}</a>`);
  }
}

/* YouTube videos, plus Twitch clips and past streams */
function embedAddress(url) {
  const yt = url.match(/(?:youtube\.com|youtube-nocookie\.com|youtu\.be)\/(?:.*[?&]v=|embed\/|shorts\/|live\/)?([A-Za-z0-9_-]{11})/);
  if (yt) return 'https://www.youtube.com/embed/' + yt[1];
  const parents = [...new Set(['tobyk1dd.com', 'www.tobyk1dd.com', location.hostname])].filter(Boolean).map(h => '&parent=' + h).join('');
  const clip = url.match(/clips\.twitch\.tv\/(?:embed\?clip=)?([A-Za-z0-9_-]+)/) || url.match(/twitch\.tv\/[^/]+\/clip\/([A-Za-z0-9_-]+)/);
  if (clip) return 'https://clips.twitch.tv/embed?clip=' + clip[1] + parents;
  const video = url.match(/twitch\.tv\/videos\/(\d+)/);
  if (video) return 'https://player.twitch.tv/?video=' + video[1] + parents + '&autoplay=false';
  return '';
}
async function insertVideo() {
  const answer = await askFields('Add a video', [{ label: 'YouTube or Twitch link', placeholder: 'https://www.youtube.com/watch?v=...' }]);
  if (!answer) return;
  const src = embedAddress(answer[0]);
  if (!src) { toast('Paste a YouTube video, Twitch clip or Twitch video link'); return; }
  insertEditorHtml(`<div class="yt-embed" contenteditable="false"><iframe src="${esc(src)}" title="Video" allowfullscreen loading="lazy"></iframe></div><p><br></p>`);
}

/* ── Write / Preview / HTML tabs ── */
function switchEditorTab(tab) {
  const htmlPane = byId('html-pane'), preview = byId('editor-preview');
  if (htmlPane.classList.contains('open') && tab !== 'html') setEditorHtml(htmlPane.value.trim());
  if (tab === 'html') { selectFigure(null); htmlPane.value = getEditorHtml(); }
  if (tab === 'preview') {
    preview.innerHTML = getEditorHtml() || '<p style="opacity:0.4;font-style:italic">Nothing to preview yet.</p>';
    initPollsInPost(preview).catch(() => {});
  } else preview.innerHTML = '';
  htmlPane.classList.toggle('open', tab === 'html');
  preview.classList.toggle('open', tab === 'preview');
  editorEl.style.display = tab === 'write' ? '' : 'none';
  const toolbar = document.querySelector('#post-modal .editor-toolbar');
  toolbar.style.display = tab === 'write' ? '' : 'none';
  if (tab !== 'write') byId('ctx-bar').classList.remove('open');
  document.querySelectorAll('.editor-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
}

function toggleEditorFullscreen() {
  const on = document.querySelector('#post-modal .modal-box').classList.toggle('is-fullscreen');
  byId('fullscreen-btn').textContent = on ? '⊡' : '⊞';
  byId('fullscreen-btn').title = on ? 'Exit fullscreen' : 'Fullscreen';
}

/* ── Toolbar state follows the cursor ── */
document.addEventListener('selectionchange', () => {
  const sel = window.getSelection();
  if (!sel.rangeCount || !editorEl.contains(sel.anchorNode)) return;
  editing.range = sel.getRangeAt(0).cloneRange();
  document.querySelectorAll('.tb-btn[data-cmd]').forEach(btn =>
    btn.classList.toggle('active', document.queryCommandState(btn.dataset.cmd)));
  const block = closestInEditor('h1,h2,h3,blockquote,pre');
  byId('format-select').value = block ? block.tagName.toLowerCase() : 'p';
  renderContextBar();
});

/* ── Extra buttons when an image or table is selected ── */
function selectFigure(fig) {
  editorEl.querySelectorAll('.is-selected').forEach(el => el.classList.remove('is-selected'));
  editing.figure = fig;
  if (fig) fig.classList.add('is-selected');
  renderContextBar();
}

function renderContextBar() {
  const bar = byId('ctx-bar');
  const button = (action, label, active) => `<button type="button" class="small-btn${active ? ' active' : ''}" data-ctx="${action}">${label}</button>`;
  let html = '';
  if (editing.figure && editorEl.contains(editing.figure)) {
    const c = editing.figure.classList;
    html = 'Image ' + button('small', 'Small', c.contains('size-small')) + button('medium', 'Medium', c.contains('size-medium')) +
      button('full', 'Full width', !c.contains('size-small') && !c.contains('size-medium')) +
      button('alt', 'Description') + button('cover', 'Use as cover') + button('remove-image', 'Remove');
  } else if (closestInEditor('table')) {
    html = 'Table ' + button('row-add', '+ Row') + button('col-add', '+ Column') + button('row-del', '− Row') +
      button('col-del', '− Column') + button('table-del', 'Remove table');
  }
  if (bar.innerHTML !== html) bar.innerHTML = html;
  bar.classList.toggle('open', !!html);
}

byId('ctx-bar').addEventListener('mousedown', e => e.preventDefault());
byId('ctx-bar').addEventListener('click', async e => {
  const action = e.target.dataset.ctx;
  if (!action) return;
  const fig = editing.figure;
  if (fig) {
    if (['small', 'medium', 'full'].includes(action)) {
      fig.classList.remove('size-small', 'size-medium');
      if (action !== 'full') fig.classList.add('size-' + action);
    } else if (action === 'alt') {
      const img = fig.querySelector('img');
      const answer = await askFields('Describe the image', [{ label: 'Description for screen readers and search', value: img.alt }], 'Save');
      if (answer) img.alt = answer[0];
    } else if (action === 'cover') {
      const src = fig.querySelector('img').src;
      editing.images = [src, ...editing.images.filter(u => u !== src)];
      renderPreviews();
      toast('Set as the cover image ✓');
    } else if (action === 'remove-image') {
      removeFigure(fig);
    }
    renderContextBar();
  } else {
    editTable(action);
  }
  editorChanged();
});

function removeFigure(fig) {
  const next = fig.nextElementSibling || fig.parentNode.appendChild(Object.assign(document.createElement('p'), { innerHTML: '<br>' }));
  fig.remove();
  selectFigure(null);
  editorEl.focus();
  placeCursorIn(next);
}

function editTable(action) {
  const table = closestInEditor('table'), cell = closestInEditor('td,th');
  if (!table) return;
  const at = cell ? cell.cellIndex : 0;
  const row = cell ? cell.parentNode : table.rows[0];
  const blank = tag => Object.assign(document.createElement(tag), { innerHTML: '<br>' });
  if (action === 'row-add') {
    const tr = document.createElement('tr');
    for (let i = 0; i < row.cells.length; i++) tr.appendChild(blank('td'));
    row.after(tr);
    placeCursorIn(tr.cells[at]);
  } else if (action === 'col-add') {
    [...table.rows].forEach(r => { const c = r.cells[Math.min(at, r.cells.length - 1)]; c.after(blank(c.tagName)); });
  } else if (action === 'row-del' && table.rows.length > 1) {
    const next = row.nextElementSibling || row.previousElementSibling;
    row.remove();
    placeCursorIn(next.cells[Math.min(at, next.cells.length - 1)]);
  } else if (action === 'col-del' && row.cells.length > 1) {
    const keep = row.cells[at ? at - 1 : 1];
    [...table.rows].forEach(r => { if (r.cells[at]) r.cells[at].remove(); });
    placeCursorIn(keep);
  } else {
    const p = blank('p');
    table.replaceWith(p);
    placeCursorIn(p);
  }
  renderContextBar();
}

/* ═══════════ TYPING SHORTCUTS ═══════════ */

const BLOCK_SHORTCUTS = {
  '#':   () => document.execCommand('formatBlock', false, 'h1'),
  '##':  () => document.execCommand('formatBlock', false, 'h2'),
  '###': () => document.execCommand('formatBlock', false, 'h3'),
  '>':   () => document.execCommand('formatBlock', false, 'blockquote'),
  '```': () => document.execCommand('formatBlock', false, 'pre'),
  '-':   () => document.execCommand('insertUnorderedList'),
  '*':   () => document.execCommand('insertUnorderedList'),
  '1.':  () => document.execCommand('insertOrderedList'),
};

function rangeToCursor(block) {
  const cursor = window.getSelection().getRangeAt(0);
  const range = document.createRange();
  range.selectNodeContents(block);
  range.setEnd(cursor.startContainer, cursor.startOffset);
  return range;
}

function selectRange(range) {
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function leaveBlock(block) {
  while (block.lastChild && block.lastChild.nodeName === 'BR') block.lastChild.remove();
  const p = Object.assign(document.createElement('p'), { innerHTML: '<br>' });
  block.after(p);
  placeCursorIn(p);
}

function handleEnter(e) {
  if (e.shiftKey) return;
  const caption = closestInEditor('figcaption');
  if (caption) { e.preventDefault(); leaveBlock(caption.closest('figure')); editorChanged(); return; }

  // New lines stay inside code, quotes and callouts. Enter on an empty last line leaves them.
  const box = closestInEditor('pre,blockquote,.callout');
  if (box) {
    e.preventDefault();
    const text = box.classList.contains('callout') ? closestInEditor('p') || box : box;
    const cursor = window.getSelection().getRangeAt(0);
    const after = document.createRange();
    after.selectNodeContents(text);
    after.setStart(cursor.endContainer, cursor.endOffset);
    let last = rangeToCursor(text).cloneContents();
    while (last && last.lastChild) last = last.lastChild;
    if (last && last.nodeName === 'BR' && !after.toString().trim()) {
      while (text.lastChild && text.lastChild.nodeName === 'BR') text.lastChild.remove();
      leaveBlock(box);
    } else document.execCommand('insertLineBreak');
    editorChanged();
    return;
  }

  const block = closestInEditor('p,div');
  if (block && block.textContent.trim() === '---') {
    e.preventDefault();
    const hr = document.createElement('hr');
    block.replaceWith(hr);
    leaveBlock(hr);
    editorChanged();
  }
}

let skipNextSpace = false;   // a space was already added after **bold** and friends
editorEl.addEventListener('keydown', e => {
  const sel = window.getSelection();
  if (skipNextSpace) {
    if (e.key === 'Shift') return;
    skipNextSpace = false;
    if (e.key === ' ') { e.preventDefault(); return; }
  }
  if ((e.key === 'Backspace' || e.key === 'Delete') && editing.figure) {
    e.preventDefault(); removeFigure(editing.figure); editorChanged(); return;
  }
  if (e.key === 'Enter' && !e.isComposing) { handleEnter(e); return; }
  if (e.key === 'Tab') {
    const cell = closestInEditor('td,th');
    if (cell) {
      e.preventDefault();
      const cells = [...cell.closest('table').querySelectorAll('td,th')];
      const next = cells[cells.indexOf(cell) + (e.shiftKey ? -1 : 1)];
      if (next) placeCursorIn(next); else if (!e.shiftKey) { editTable('row-add'); placeCursorIn(closestInEditor('tr').cells[0]); editorChanged(); }
    } else if (closestInEditor('li')) {
      e.preventDefault(); document.execCommand(e.shiftKey ? 'outdent' : 'indent'); editorChanged();
    } else if (closestInEditor('pre')) {
      e.preventDefault(); document.execCommand('insertText', false, '  ');
    }
    return;
  }
  if (e.key === ' ' && sel.isCollapsed && !closestInEditor('h1,h2,h3,li,pre,blockquote,td,th,.callout,figcaption')) {
    const block = closestInEditor('p,div');
    const range = block && rangeToCursor(block);
    const action = range && BLOCK_SHORTCUTS[range.toString()];
    if (action) {
      e.preventDefault();
      selectRange(range);
      document.execCommand('delete');
      action();
      liftLists();
      editorChanged();
    }
  }
});

/* **bold**, *italic*, ~~struck~~ and `code` turn into formatting as the last mark is typed */
const INLINE_SHORTCUTS = [
  [/\*\*([^*]+)\*\*$/, 'strong'],
  [/(?<!\*)\*([^*\s][^*]*)\*$/, 'em'],
  [/~~([^~]+)~~$/, 's'],
  [/`([^`]+)`$/, 'code'],
];
editorEl.addEventListener('input', e => {
  if (e.inputType === 'insertText' && '*~`'.includes(e.data || ' ')) {
    const { anchorNode: node, anchorOffset: at } = window.getSelection();
    if (node && node.nodeType === 3 && !closestInEditor('pre,code')) {
      const before = node.data.slice(0, at);
      for (const [pattern, tag] of INLINE_SHORTCUTS) {
        const hit = before.match(pattern);
        if (!hit) continue;
        const range = document.createRange();
        range.setStart(node, hit.index);
        range.setEnd(node, at);
        selectRange(range);
        document.execCommand('insertHTML', false, `<${tag}>${esc(hit[1])}</${tag}>&nbsp;`);
        skipNextSpace = true;
        break;
      }
    }
  }
  editorChanged();
});

editorEl.addEventListener('click', e => {
  const img = e.target.closest('img');
  if (!img) { selectFigure(null); return; }
  let fig = img.closest('figure');
  if (!fig) {   // plain image from an older post or a paste
    fig = document.createElement('figure');
    fig.className = 'post-figure';
    img.replaceWith(fig);
    fig.append(img, document.createElement('figcaption'));
  }
  selectFigure(fig);
});

/* ═══════════ PASTE AND DROP ═══════════ */

const PASTE_TAGS = new Set('P BR B STRONG I EM U S STRIKE A H1 H2 H3 UL OL LI BLOCKQUOTE PRE CODE HR IMG FIGURE FIGCAPTION TABLE TBODY THEAD TR TH TD DIV SPAN IFRAME'.split(' '));
const PASTE_CLASSES = /^(callout(-info|-tip|-warn|-icon)?|yt-embed|poll-embed|post-figure|size-(small|medium)|post-table)$/;
const EMBED_HOSTS = /^https:\/\/(www\.youtube\.com\/embed\/|clips\.twitch\.tv\/embed|player\.twitch\.tv\/)/;

/* Keep the structure of pasted text but drop the other site's or Word's styling */
function cleanPastedHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,meta,link,title,noscript,template,object,embed,svg,button,input,select,textarea').forEach(n => n.remove());
  const rename = (el, tag) => { const n = doc.createElement(tag); n.append(...el.childNodes); el.replaceWith(n); return n; };
  const clean = node => {
    [...node.childNodes].forEach(clean);
    if (node.nodeType === 8) { node.remove(); return; }
    if (node.nodeType !== 1 || node === doc.body) return;
    let el = node;
    const style = el.getAttribute('style') || '';
    const classes = [...el.classList].filter(c => PASTE_CLASSES.test(c));
    if (el.tagName === 'IFRAME' && !EMBED_HOSTS.test(el.src)) { el.remove(); return; }
    if (el.tagName === 'IMG' && !/^https?:/i.test(el.getAttribute('src') || '')) { el.remove(); return; }
    if (/^H[456]$/.test(el.tagName)) el = rename(el, 'h3');
    if (el.tagName === 'SPAN' && !classes.length && /font-weight:\s*(bold|[6-9]00)/i.test(style)) el = rename(el, 'strong');
    if (el.tagName === 'DIV' && !classes.length && !el.querySelector('p,div,h1,h2,h3,ul,ol,table,pre,blockquote,figure,hr') && el.textContent.trim()) el = rename(el, 'p');
    const plain = !classes.length && (el.tagName === 'SPAN' || el.tagName === 'DIV' || (el.tagName === 'B' && /font-weight:\s*(normal|400)/i.test(style)));
    if (plain || !PASTE_TAGS.has(el.tagName)) { el.replaceWith(...el.childNodes); return; }
    for (const { name, value } of [...el.attributes]) {
      const keep = (name === 'href' && /^(https?:|mailto:|\/|#)/i.test(value)) || (name === 'src' && /^(IMG|IFRAME)$/.test(el.tagName)) ||
        name === 'alt' || name === 'data-poll-id' || name === 'colspan' || name === 'rowspan' ||
        (el.tagName === 'IFRAME' && (name === 'title' || name === 'loading' || name === 'allowfullscreen'));
      if (!keep) el.removeAttribute(name);
    }
    if (el.tagName === 'TABLE') classes.push('post-table');
    if (classes.length) el.className = [...new Set(classes)].join(' ');
    if (classes.includes('poll-embed') || classes.includes('yt-embed')) el.setAttribute('contenteditable', 'false');
  };
  clean(doc.body);
  return doc.body.innerHTML.trim();
}

editorEl.addEventListener('paste', e => {
  const data = e.clipboardData;
  const html = data.getData('text/html');
  const images = [...data.files].filter(f => f.type.startsWith('image/'));
  if (closestInEditor('pre,figcaption')) {
    e.preventDefault();
    const lines = data.getData('text/plain').replace(/\r/g, '');
    document.execCommand('insertHTML', false, closestInEditor('pre') ? esc(lines).replace(/\n/g, '<br>') : esc(lines).replace(/\s+/g, ' '));
  } else if (images.length && !htmlToText(html)) {
    e.preventDefault();
    addInlineImages(images);
  } else if (html) {
    e.preventDefault();
    document.execCommand('insertHTML', false, cleanPastedHtml(html));
  }
  editorChanged();
});

['dragenter', 'dragover'].forEach(type => editorEl.addEventListener(type, e => {
  if (![...e.dataTransfer.types].includes('Files')) return;
  e.preventDefault();
  editorEl.classList.add('is-dropping');
}));
['dragleave', 'drop'].forEach(type => editorEl.addEventListener(type, () => editorEl.classList.remove('is-dropping')));
editorEl.addEventListener('drop', e => {
  const files = [...e.dataTransfer.files];
  if (!files.length) return;
  e.preventDefault();
  if (document.caretRangeFromPoint) {
    const range = document.caretRangeFromPoint(e.clientX, e.clientY);
    if (range && editorEl.contains(range.startContainer)) editing.range = range;
  }
  addInlineImages(files);
});

/* ═══════════ IMAGES ═══════════ */

const MAX_IMAGE_SIDE = 1920;

/* Phone photos are far bigger than the page shows them, so shrink before uploading */
async function shrinkImage(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 400 * 1024) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(done => canvas.toBlob(done, 'image/webp', 0.86));
    return blob && blob.size < file.size ? blob : file;
  } catch { return file; }
}

async function uploadImage(file) {
  editing.uploads++;
  byId('upload-status').textContent = 'Uploading...';
  try {
    const blob = await shrinkImage(file);
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' }[blob.type];
    if (!ext) throw new Error('use a JPG, PNG, WebP, GIF or AVIF image');
    const path = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
    const { error } = await db.storage.from('blog-images').upload(path, blob, { contentType: blob.type });
    if (error) throw error;
    return db.storage.from('blog-images').getPublicUrl(path).data.publicUrl;
  } catch (err) {
    toast('Image not uploaded: ' + err.message);
    return null;
  } finally {
    editing.uploads--;
    if (!editing.uploads) byId('upload-status').textContent = '';
  }
}

/* An upload can finish after the editor was closed or moved to another post */
function sameEditor(session) { return byId('post-modal').classList.contains('open') && editing.session === session; }

async function addInlineImages(files) {
  const session = editing.session;
  for (const file of files) {
    const url = await uploadImage(file);
    if (!url || !sameEditor(session)) continue;
    insertEditorHtml(`<figure class="post-figure"><img src="${esc(url)}" alt="" loading="lazy"><figcaption></figcaption></figure><p><br></p>`);
  }
  byId('f-inline-image').value = '';
}

async function handleImageUpload(files) {
  const session = editing.session;
  for (const file of [...files]) {
    const url = await uploadImage(file);
    if (!url || !sameEditor(session)) continue;
    editing.images.push(url);
    renderPreviews();
    formChanged();
  }
  byId('f-images').value = '';
}

function renderPreviews() {
  byId('img-preview-grid').innerHTML = editing.images.map((url, i) => `
    <div class="preview-thumb${i ? '' : ' is-cover'}">
      <img src="${esc(url)}" alt="Post image ${i + 1}">
      <button type="button" class="thumb-remove" onclick="removeImg(${i})" title="Remove">✕</button>
      ${i ? '' : '<div class="cover-label">Cover</div>'}
      <div class="thumb-tools">
        <button type="button" onclick="moveImg(${i},-1)" ${i ? '' : 'disabled'} title="Move earlier">←</button>
        <button type="button" onclick="moveImg(${i},1)" ${i < editing.images.length - 1 ? '' : 'disabled'} title="Move later">→</button>
      </div>
    </div>`).join('');
}
function removeImg(i) { editing.images.splice(i, 1); renderPreviews(); formChanged(); }
function moveImg(i, by) {
  const [url] = editing.images.splice(i, 1);
  editing.images.splice(i + by, 0, url);
  renderPreviews();
  formChanged();
}

/* ═══════════ TAG SUGGESTIONS ═══════════ */

function renderTagSuggestions() {
  const used = parseTags(byId('f-tags').value).map(t => t.toLowerCase());
  const all = new Map();
  (window._cachedPosts || []).forEach(p => (p.tags || []).forEach(t => { if (!all.has(t.toLowerCase())) all.set(t.toLowerCase(), t); }));
  byId('tag-suggestions').innerHTML = [...all.entries()].filter(([key]) => !used.includes(key)).slice(0, 15)
    .map(([, t]) => `<button type="button" class="small-btn" data-tag="${esc(t)}">+ ${esc(t)}</button>`).join('');
}
byId('tag-suggestions').addEventListener('click', e => {
  const tag = e.target.dataset.tag;
  if (!tag) return;
  byId('f-tags').value = [...parseTags(byId('f-tags').value), tag].join(', ');
  renderTagSuggestions();
  formChanged();
});

/* ═══════════ VERSION HISTORY ═══════════ */

let versions = [];
async function openHistory() {
  if (!editing.id) return;
  byId('history-list').innerHTML = '<p class="manager-empty">Loading...</p>';
  byId('history-modal').classList.add('open');
  const { data, error } = await db.from('blog_post_versions').select('*').eq('post_id', editing.id).order('id', { ascending: false });
  versions = data || [];
  byId('history-list').innerHTML = error ? `<p class="manager-empty">Could not load: ${esc(error.message)}</p>`
    : !versions.length ? '<p class="manager-empty">No earlier versions yet. One is kept each time you save a change.</p>'
    : versions.map((v, i) => `<div class="manager-row">
        <div class="manager-info"><div class="manager-title">${esc(v.title)}</div>
        <div class="manager-meta">Replaced ${formatDateTime(new Date(v.saved_at))} · ${countWords(v.content)} words</div></div>
        <div class="manager-actions"><button class="small-btn" data-show="${i}">Show</button><button class="small-btn" data-restore="${i}">Use this version</button></div>
      </div>`).join('');
}
function closeHistory() { byId('history-modal').classList.remove('open'); }

byId('history-list').addEventListener('click', e => {
  const { show, restore } = e.target.dataset;
  if (show) {
    const row = e.target.closest('.manager-row'), open = row.querySelector('.version-preview');
    if (open) { open.remove(); return; }
    const div = document.createElement('div');
    div.className = 'version-preview post-content';
    div.innerHTML = versions[show].content;
    row.appendChild(div);
  }
  if (restore) {
    const v = versions[restore];
    fillForm({ ...readForm(), title: v.title, content: v.content, excerpt: v.excerpt, tags: v.tags, images: v.images });
    closeHistory();
    switchEditorTab('write');
    formChanged();
    toast('Earlier version loaded. Save to keep it');
  }
});

/* ═══════════ POST MANAGER ═══════════ */

let managerFilter = 'all';

function openManager() { if (!isAdmin) return; byId('manager-modal').classList.add('open'); renderManager(); }
function closeManager() { byId('manager-modal').classList.remove('open'); }

function renderManager() {
  const posts = window._cachedPosts || [];
  const counts = { all: posts.length, published: 0, scheduled: 0, draft: 0 };
  posts.forEach(p => counts[postStatus(p)]++);
  const names = { all: 'All', published: 'Published', scheduled: 'Scheduled', draft: 'Drafts' };
  byId('manager-filters').innerHTML = Object.keys(names).map(k =>
    `<button class="small-btn${k === managerFilter ? ' active' : ''}" data-filter="${k}">${names[k]} (${counts[k]})</button>`).join('');

  const q = byId('manager-search').value.trim().toLowerCase();
  const rows = sortPosts(posts).filter(p =>
    (managerFilter === 'all' || postStatus(p) === managerFilter) &&
    (!q || p.title.toLowerCase().includes(q) || (p.tags || []).some(t => t.toLowerCase().includes(q))));

  byId('manager-list').innerHTML = rows.map(p => {
    const status = postStatus(p), id = esc(p.id);
    const when = status === 'draft' ? 'Started ' + formatDateTime(new Date(p.created_at)) : formatDateTime(postDate(p));
    const action = (name, label, cls = '') => `<button class="small-btn ${cls}" data-action="${name}" data-id="${id}">${label}</button>`;
    return `<div class="manager-row">
      <div class="manager-info">
        <div class="manager-title">${p.pinned ? '📌 ' : ''}${esc(p.title)}</div>
        <div class="manager-meta"><span class="status-badge ${status}">${status}</span><span>${when}</span><span>${countWords(p.content)} words</span></div>
      </div>
      <div class="manager-actions">
        ${action('edit', '✏️ Edit')}<a class="small-btn" style="text-decoration:none" href="post.html?id=${id}" target="_blank">${status === 'published' ? 'View' : 'Preview'}</a>
        ${action('pin', p.pinned ? 'Unpin' : 'Pin', 'needs-workflow')}${action('copy', 'Duplicate', 'needs-workflow')}${action('delete', '🗑️ Delete')}
      </div></div>`;
  }).join('') || '<p class="manager-empty">Nothing here.</p>';
}

byId('manager-search').addEventListener('input', renderManager);
byId('manager-filters').addEventListener('click', e => {
  if (!e.target.dataset.filter) return;
  managerFilter = e.target.dataset.filter;
  renderManager();
});
byId('manager-list').addEventListener('click', async e => {
  const { action, id } = e.target.dataset;
  const post = action && (window._cachedPosts || []).find(p => p.id === id);
  if (!post) return;
  if (action === 'edit') { openEditModal(id); return; }
  if (action === 'delete') { deletePost(id); return; }
  e.target.disabled = true;
  const { error } = action === 'pin'
    ? await db.from('blog_posts').update({ pinned: !post.pinned }).eq('id', id)
    : await db.from('blog_posts').insert([{ title: (post.title + ' (copy)').slice(0, 100), content: post.content, excerpt: post.excerpt, tags: post.tags, images: post.images, status: 'draft' }]);
  toast(error ? 'Error: ' + error.message : action === 'copy' ? 'Copied to drafts ✓' : post.pinned ? 'Unpinned' : 'Pinned to the top ✓');
  await loadPosts();
  renderManager();
});

function downloadBackup() {
  const file = new Blob([JSON.stringify(window._cachedPosts || [], null, 2)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: `blog-backup-${toLocalInput(new Date()).slice(0, 10)}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ═══════════ WIRING ═══════════ */

['f-title', 'f-excerpt', 'f-tags', 'f-publish-at', 'f-pinned'].forEach(id => byId(id).addEventListener('input', formChanged));
byId('f-title').addEventListener('input', updateTitleCount);
byId('f-tags').addEventListener('input', renderTagSuggestions);
byId('f-publish-at').addEventListener('input', updatePublishButtons);
byId('html-pane').addEventListener('input', () => { editorEl.innerHTML = byId('html-pane').value; editorChanged(); });

document.addEventListener('keydown', e => {
  if (!byId('post-modal').classList.contains('open') || !(e.ctrlKey || e.metaKey) || e.altKey || document.querySelector('dialog[open]')) return;
  const key = e.key.toLowerCase();
  if (key === 's') {
    e.preventDefault();
    const live = editing.post && postStatus(editing.post) !== 'draft';
    if (workflowReady && !live) { if (!byId('draft-btn').disabled) savePost('draft'); }
    else { autosave(); toast(live ? 'Kept on this device. Press Update to change the live post' : 'Kept on this device'); }
  }
  if (key === 'k' && document.activeElement === editorEl) { e.preventDefault(); insertLink(); }
});
