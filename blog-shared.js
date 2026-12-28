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
