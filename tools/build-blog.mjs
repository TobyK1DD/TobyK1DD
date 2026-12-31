// Gives every live blog post its own page and lists it in the sitemap.
// Runs in .github/workflows/static.yml on each deploy and every 15 minutes, so
// new, edited, scheduled and deleted posts all carry through by themselves.
//
//   blog/<name>/index.html   the post, made from post.html
//   blog/posts.json          which post has which page
//   sitemap.xml, Blog.html   get links to the posts
//
// These files are only made for the deploy. They are not saved in the repository.
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';

const SITE = 'https://tobyk1dd.com';
const LIVE = process.env.LIVE_SITE || SITE;      // only changed when testing
const COMMIT = process.env.GITHUB_SHA || 'local';
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const write = (file, text) => writeFileSync(new URL('../' + file, import.meta.url), text);

// The page's own helpers, so built pages match what the browser renders
const shared = vm.createContext({ URL });
vm.runInContext(read('blog-shared.js'), shared);
shared.htmlToText = htmlToText;                  // the original needs a browser
const { esc, postDate, postStatus, postDescription, postImage, postArticle, postNav } = shared;

function htmlToText(html) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return String(html || '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/td|\/th|\/pre|\/blockquote)\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec, hex, name) =>
      dec ? String.fromCodePoint(+dec) : hex ? String.fromCodePoint(parseInt(hex, 16)) : named[name] ?? all)
    .replace(/\s+/g, ' ').trim();
}

// If the database or the live site can't be read, stop: the site stays as it is.
async function getJson(url, options, missing) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
      if (res.status === 404 && missing) return missing;
      if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
      return await res.json();
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise(done => setTimeout(done, attempt * 3000));
    }
  }
}

// Replaces exactly one thing, or stops the deploy if the page has changed shape
function swap(text, find, replacement, where) {
  const parts = text.split(find);
  if (parts.length !== 2) throw new Error(`${where}: expected one "${find}", found ${parts.length - 1}`);
  return parts.join(replacement);
}

function slugify(title) {
  const slug = String(title).normalize('NFKD').replace(/[\u0300-\u036f'’]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return (slug.length > 70 ? slug.slice(0, 70).replace(/-[^-]*$/, '') : slug) || 'post';
}

// ── Read the posts ──
// This is the same public key the site uses, so drafts and scheduled posts are never sent here.
const template = read('post.html');
const [, api] = template.match(/SUPABASE_URL\s*=\s*'([^']+)'/);
const [, key] = template.match(/SUPABASE_ANON\s*=\s*'([^']+)'/);
const columns = 'id,title,content,excerpt,tags,images,status,publish_at,created_at,updated_at';
const rows = await getJson(`${process.env.POSTS_API || api}/rest/v1/blog_posts?select=${columns}&order=created_at,id`,
  { headers: { apikey: key, Authorization: `Bearer ${key}` } });
const posts = rows.filter(p => postStatus(p) === 'published');

// ── Pick addresses ──
// A post keeps the address it already has, even if its title changes later.
const live = await getJson(`${LIVE}/blog/posts.json?t=${Date.now()}`, {}, { pages: {} });
const pages = {};
for (const p of posts) if (live.pages[p.id]) pages[p.id] = live.pages[p.id];
for (const p of posts) {
  if (pages[p.id]) continue;
  const path = `/blog/${slugify(p.title)}/`;
  pages[p.id] = Object.values(pages).includes(path) ? path.replace(/\/$/, `-${p.id.slice(0, 8)}/`) : path;
}

const hash = createHash('sha256').update(JSON.stringify(posts)).digest('hex');
const changed = live.hash !== hash || live.commit !== COMMIT;
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);

// ── Write the pages ──
function buildPage(p) {
  const title = `${p.title} — TobyK1DD Blog`;
  const url = SITE + pages[p.id];
  const description = postDescription(p);
  const published = postDate(p).toISOString();
  const data = {
    '@context': 'https://schema.org', '@type': 'BlogPosting',
    headline: p.title, description, url, mainEntityOfPage: url, image: postImage(p),
    datePublished: published, dateModified: modified(p).toISOString(),
    author: { '@type': 'Person', name: 'TobyK1DD', url: SITE + '/About_Me.html' },
  };
  let html = template;
  const put = (find, replacement) => { html = swap(html, find, replacement, 'post.html'); };
  const meta = (name, value) => {
    const tag = new RegExp(`(<meta (?:name|property)="${name}"\\s+content=")[^"]*(">)`);
    if (!tag.test(html)) throw new Error(`post.html: no ${name} tag`);
    html = html.replace(tag, (_, start, end) => start + esc(value) + end);
  };
  // The post itself goes in last, so nothing written in it can be mistaken for the template
  put('<title>Post — TobyK1DD</title>', `<title>${esc(title)}</title>
  <link rel="canonical" href="${url}">
  <meta property="article:published_time" content="${published}">
  <script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`);
  for (const name of ['og:title', 'twitter:title']) meta(name, title);
  for (const name of ['description', 'og:description', 'twitter:description']) meta(name, description);
  for (const name of ['og:image', 'twitter:image']) meta(name, postImage(p));
  if (postImage(p) !== SITE + '/og-image.png') html = html.replace(/\s*<meta property="og:image:(width|height)"[^>]*>/g, '');
  meta('og:url', url);
  put('<div class="post-page">', `<div class="post-page" data-post-id="${esc(p.id)}">`);
  put('<div id="post-win" class="win" style="display:none">', '<div id="post-win" class="win" style="display:flex">');
  put('<div id="post-loading" class="win">', '<div id="post-loading" class="win" style="display:none">');
  put('<!-- Loading state -->', postNav(p, posts, pages));
  put('id="post-winbar-title">post.exe<', `id="post-winbar-title">post.exe — ${esc(p.title)}<`);
  put('id="post-inner"></div>', `id="post-inner">${postArticle(p)}</div>`);
  return html;
}

function modified(p) { return new Date(Math.max(postDate(p), new Date(p.updated_at || 0))); }

for (const p of posts) {
  mkdirSync(new URL('..' + pages[p.id], import.meta.url), { recursive: true });
  write(pages[p.id].slice(1) + 'index.html', buildPage(p));
}
mkdirSync(new URL('../blog/', import.meta.url), { recursive: true });
write('blog/posts.json', JSON.stringify({ commit: COMMIT, hash, pages }, null, 1));

const newestFirst = [...posts].sort((a, b) => postDate(b) - postDate(a));
write('sitemap.xml', swap(read('sitemap.xml'), '</urlset>', newestFirst.map(p =>
  `  <url><loc>${SITE}${pages[p.id]}</loc><lastmod>${modified(p).toISOString()}</lastmod></url>\n`).join('') + '</urlset>', 'sitemap.xml'));

// Blog.html loads its list with JavaScript. This gives crawlers that don't run it the links too.
write('Blog.html', swap(read('Blog.html'), '<div id="pagination"', `<noscript><ul>${newestFirst.map(p =>
  `<li><a href="${pages[p.id]}">${esc(p.title)}</a></li>`).join('')}</ul></noscript>\n      <div id="pagination"`, 'Blog.html'));

console.log(`${posts.length} posts, ${changed ? 'changed since' : 'same as'} the live site`);
for (const p of posts) console.log(`  ${pages[p.id]}`);
