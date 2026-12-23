/* A deliberately small markdown renderer for the editor's live preview.

   This is NOT the renderer the site uses — that is MDX, compiled at build
   time with remark-gfm, rehype-slug and rehype-autolink-headings. This one
   exists so the editor can show a plausible preview as you type without
   shipping an MDX compiler to the browser.

   It covers what an article actually uses: headings, paragraphs, bold,
   italic, inline code, links, images, lists, blockquotes, fenced code and
   horizontal rules. Tables render as plain text, which is a reasonable thing
   to be mildly wrong about in a preview. */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* Only schemes that cannot execute. Markdown link syntax happily carries
   `javascript:`, and the preview renders through dangerouslySetInnerHTML, so
   `[x](javascript:alert(1))` would otherwise become a live link in the
   dashboard. Anything else is rendered as plain text, which is also the more
   useful signal to the author that the link is wrong. */
function safeHref(href: string): string | null {
  return /^(https?:\/\/|\/|#|mailto:)/i.test(href) ? href : null;
}

function inline(s: string): string {
  let out = escapeHtml(s);
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  out = out.replace(
    /!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g,
    (m, alt, src) => {
      const safe = safeHref(src);
      return safe ? `<img src="${safe}" alt="${alt}" loading="lazy" />` : m;
    },
  );
  out = out.replace(
    /\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g,
    (m, text, href) => {
      const safe = safeHref(href);
      return safe ? `<a href="${safe}">${text}</a>` : m;
    },
  );
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  return out;
}

export function renderPreview(body: string): string {
  const lines = body.split("\n");
  const html: string[] = [];
  let i = 0;
  let listTag: "ul" | "ol" | null = null;

  const closeList = () => {
    if (listTag) {
      html.push(`</${listTag}>`);
      listTag = null;
    }
  };

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code
    if (/^\s{0,3}(```|~~~)/.test(line)) {
      closeList();
      const fence = line.trim().slice(0, 3);
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        buf.push(lines[i]);
        i += 1;
      }
      i += 1;
      html.push(`<pre><code>${escapeHtml(buf.join("\n"))}</code></pre>`);
      continue;
    }

    if (!line.trim()) {
      closeList();
      i += 1;
      continue;
    }

    const heading = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      closeList();
      const level = heading[1].length;
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      closeList();
      html.push("<hr />");
      i += 1;
      continue;
    }

    if (/^\s{0,3}>\s?/.test(line)) {
      closeList();
      html.push(`<blockquote>${inline(line.replace(/^\s{0,3}>\s?/, ""))}</blockquote>`);
      i += 1;
      continue;
    }

    const ul = /^\s{0,3}[-*+]\s+(.*)$/.exec(line);
    const ol = /^\s{0,3}\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      const want = ul ? "ul" : "ol";
      if (listTag !== want) {
        closeList();
        html.push(`<${want}>`);
        listTag = want;
      }
      html.push(`<li>${inline((ul ?? ol)![1])}</li>`);
      i += 1;
      continue;
    }

    // Table rows pass through as plain paragraphs; close enough for a preview.
    closeList();
    const para: string[] = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s{0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|~~~)/.test(lines[i])
    ) {
      para.push(lines[i]);
      i += 1;
    }
    html.push(`<p>${inline(para.join(" "))}</p>`);
  }

  closeList();
  return html.join("\n");
}
