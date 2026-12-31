/* Small helpers used by both Blog.html and post.html */

/* The date readers see. publish_at only exists once blog-tools-setup.sql has been run. */
function postDate(p) { return new Date(p.publish_at || p.created_at); }

function postStatus(p) {
  if (p.status === 'draft') return 'draft';
  return postDate(p) > new Date() ? 'scheduled' : 'published';
}

function htmlToText(html) {
  const spaced = String(html || '').replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/td|\/th|\/pre|\/blockquote)\b[^>]*>/gi, ' $&');
  const doc = new DOMParser().parseFromString(spaced, 'text/html');
  return doc.body.textContent.replace(/\s+/g, ' ').trim();
}

function countWords(html) {
  const text = htmlToText(html);
  return text ? text.split(' ').length : 0;
}

function readingTime(html) { return Math.max(1, Math.round(countWords(html) / 220)) + ' min read'; }

/* Pinned posts first, then newest first */
function sortPosts(posts) {
  return [...posts].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || postDate(b) - postDate(a));
}

function esc(s) { return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

function renderContent(c) {
  if (!c) return '';
  if (/<[a-zA-Z][\s\S]*>/.test(c)) return c;
  return esc(c).replace(/\n/g,'<br>');
}

/* ── Post pages ──
   Every live post gets its own page, such as /blog/my-first-post/, made by
   tools/build-blog.mjs when the site deploys. That script also uses the
   functions below, so the built page and the live one match. */

/* Post id → page address. A post that is too new to have a page is not in it yet. */
const blogPages = typeof window === 'undefined' ? {} :
  fetch('/blog/posts.json').then(r => r.ok ? r.json() : {}).then(d => d.pages || {}).catch(() => ({}));

function postUrl(p, pages) { return pages[p.id] || '/post.html?id=' + encodeURIComponent(p.id); }

/* What Google, Discord and Twitter show under the title */
function postDescription(p) {
  const text = (p.excerpt || '').trim() || htmlToText(p.content) || p.title;
  return text.length > 200 ? text.slice(0, 200).trim() + '...' : text;
}

function postImage(p) {
  return (p.images || []).find(src => /^https?:/i.test(src)) || 'https://tobyk1dd.com/og-image.png';
}

function postArticle(p) {
  const [hero, ...extra] = p.images || [];
  const date = postDate(p).toLocaleDateString('en-GB', { day:'numeric', month:'long', year:'numeric' });
  const tags = (p.tags || []).map(t => `<a class="tag" href="/Blog.html?tag=${encodeURIComponent(t)}">${esc(t)}</a>`).join('');
  return `${hero ? `<img class="post-hero-img" src="${esc(hero)}" alt="${esc(p.title)}">` : ''}
    <div class="post-meta-row">
      <span class="post-date-full">${date} · ${readingTime(p.content)}</span>
      ${tags}
    </div>
    <h1 class="post-title-full">${esc(p.title)}</h1>
    <div class="post-body-content">${renderContent(p.content)}</div>
    ${extra.map(src => `<img src="${esc(src)}" style="max-width:100%;border-radius:6px;margin-top:10px;border:3px solid var(--border)" alt="Post image">`).join('')}`;
}

/* Links to the older and newer post */
function postNav(post, posts, pages) {
  const list = posts.filter(p => postStatus(p) === 'published').sort((a, b) => postDate(a) - postDate(b));
  const at = list.findIndex(p => p.id === post.id);
  const link = (p, label) => p ? `<a href="${esc(postUrl(p, pages))}"><small>${label}</small>${esc(p.title)}</a>` : '';
  const html = link(list[at - 1], '← Older') + link(list[at + 1], 'Newer →');
  return html && `<nav class="post-nav" aria-label="More posts">${html}</nav>`;
}
