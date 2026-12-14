/**
 * Streaming-safe GFM Markdown parser that splits content into text/HTML blocks and
 * interactive code blocks (so React can render Copy + "Run in Terminal" buttons cleanly).
 */

export type MarkdownSegment =
  | { type: "html"; html: string }
  | { type: "code"; language: string; code: string; closed: boolean };

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatInline(text: string): string {
  let out = escapeHtml(text);
  // Inline code
  out = out.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
  // Bold + italic
  out = out.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  // Bold
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  // Italic
  out = out.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>");
  // Strikethrough
  out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  // Links (only http/https)
  out = out.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
    '<a href="$2" target="_blank" rel="noreferrer" class="underline text-[var(--primary)]">$1</a>',
  );
  return out;
}

function renderProseBlock(raw: string): string {
  const lines = raw.split(/\r?\n/);
  const out: string[] = [];
  let inUl = false;
  let inOl = false;
  let inTable = false;

  const closeLists = () => {
    if (inUl) {
      out.push("</ul>");
      inUl = false;
    }
    if (inOl) {
      out.push("</ol>");
      inOl = false;
    }
    if (inTable) {
      out.push("</tbody></table>");
      inTable = false;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      closeLists();
      continue;
    }

    // GFM table detection
    if (
      !inTable &&
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      closeLists();
      const headers = trimmed
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => `<th>${formatInline(c.trim())}</th>`)
        .join("");
      out.push(`<table><thead><tr>${headers}</tr></thead><tbody>`);
      inTable = true;
      i += 1; // skip separator row
      continue;
    }

    if (inTable) {
      if (trimmed.includes("|")) {
        const cells = trimmed
          .replace(/^\||\|$/g, "")
          .split("|")
          .map((c) => `<td>${formatInline(c.trim())}</td>`)
          .join("");
        out.push(`<tr>${cells}</tr>`);
        continue;
      } else {
        out.push("</tbody></table>");
        inTable = false;
      }
    }

    // Headings
    const heading = trimmed.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      closeLists();
      const level = heading[1].length;
      out.push(`<h${level}>${formatInline(heading[2])}</h${level}>`);
      continue;
    }

    // Blockquote
    if (trimmed.startsWith("> ")) {
      closeLists();
      out.push(`<blockquote>${formatInline(trimmed.slice(2))}</blockquote>`);
      continue;
    }

    // Unordered list
    const ulMatch = trimmed.match(/^[-*+]\s+(.*)$/);
    if (ulMatch) {
      if (inOl) {
        out.push("</ol>");
        inOl = false;
      }
      if (!inUl) {
        out.push("<ul>");
        inUl = true;
      }
      out.push(`<li>${formatInline(ulMatch[1])}</li>`);
      continue;
    }

    // Ordered list
    const olMatch = trimmed.match(/^\d+\.\s+(.*)$/);
    if (olMatch) {
      if (inUl) {
        out.push("</ul>");
        inUl = false;
      }
      if (!inOl) {
        out.push("<ol>");
        inOl = true;
      }
      out.push(`<li>${formatInline(olMatch[1])}</li>`);
      continue;
    }

    closeLists();
    out.push(`<p>${formatInline(line)}</p>`);
  }

  closeLists();
  return out.join("\n");
}

/**
 * Parse streaming-safe Markdown into HTML prose segments and fenced code blocks.
 * Unclosed code fences at the end of a live stream are still rendered cleanly as a code block.
 */
export function parseStreamingMarkdown(source: string): MarkdownSegment[] {
  const segments: MarkdownSegment[] = [];
  const lines = source.split(/\r?\n/);
  let proseBuf: string[] = [];
  let inFence = false;
  let fenceLang = "";
  let codeBuf: string[] = [];

  const flushProse = () => {
    const joined = proseBuf.join("\n").trim();
    if (joined) {
      segments.push({ type: "html", html: renderProseBlock(joined) });
    }
    proseBuf = [];
  };

  for (const line of lines) {
    const fenceMatch = line.match(/^```([a-zA-Z0-9_+#.-]*)\s*$/);
    if (fenceMatch) {
      if (!inFence) {
        flushProse();
        inFence = true;
        fenceLang = fenceMatch[1] || "text";
        codeBuf = [];
      } else {
        segments.push({
          type: "code",
          language: fenceLang,
          code: codeBuf.join("\n"),
          closed: true,
        });
        inFence = false;
        fenceLang = "";
        codeBuf = [];
      }
    } else if (inFence) {
      codeBuf.push(line);
    } else {
      proseBuf.push(line);
    }
  }

  if (inFence) {
    segments.push({
      type: "code",
      language: fenceLang,
      code: codeBuf.join("\n"),
      closed: false,
    });
  } else {
    flushProse();
  }

  return segments;
}

export function isShellLanguage(lang: string): boolean {
  return /^(sh|bash|zsh|shell|pwsh|powershell|ps1|cmd|bat|console)$/i.test(lang.trim());
}
