import type { Content, ContentTable, ContentText, Style } from "pdfmake/interfaces";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

// Preserve raw tags as text, without parsing them as HTML or fetching embedded resources.
const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkRehype, { allowDangerousHtml: true });
type HtmlNode = ReturnType<typeof markdown.runSync>["children"][number];
type HtmlElement = Extract<HtmlNode, { type: "element" }>;
type InlineStyle = Style & Pick<ContentText, "link">;
type Cell = Pick<ContentText, "text" | "alignment">;

function safeLink(href: unknown) {
  if (typeof href !== "string") return undefined;
  try {
    const url = new URL(href);
    return ["https:", "http:", "mailto:"].includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function inline(nodes: HtmlNode[], style: InlineStyle = {}): ContentText[] {
  return nodes.flatMap((node): ContentText[] => {
    if (node.type === "text" || node.type === "raw") return [{ text: node.value, ...style }];
    if (node.type !== "element") return [];
    switch (node.tagName) {
      case "strong": return inline(node.children, { ...style, bold: true });
      case "em": return inline(node.children, { ...style, italics: true });
      case "del": return inline(node.children, { ...style, decoration: "lineThrough" });
      case "code": return inline(node.children, { ...style, background: "#f3efe5" });
      case "sup": return inline(node.children, { ...style, sup: true });
      case "br": return [{ text: "\n", ...style }];
      case "img": return [{ text: String(node.properties.alt ?? ""), ...style }];
      case "input": return [{ text: node.properties.checked ? "[x] " : "[ ] ", ...style }];
      case "a": {
        const link = safeLink(node.properties.href);
        return inline(node.children, link ? { ...style, link, decoration: "underline", color: "#286e59" } : style);
      }
      default: return inline(node.children, style);
    }
  });
}

function elements(nodes: HtmlNode[]) {
  return nodes.filter((node): node is HtmlElement => node.type === "element");
}

export function pdfRulesTable(headings: Cell[], rows: Cell[][]): Content {
  if (headings.length > 6) {
    // A printed page has a fixed width. Keep wide tables readable as labelled records.
    if (rows.length === 0) {
      return { stack: headings.map((heading) => ({ text: heading.text, bold: true })), margin: [0, 0, 0, 10] };
    }
    return { stack: rows.map((row) => ({
      stack: headings.map((heading, i) => ({ text: [{ text: heading.text, bold: true }, "  ", { text: row[i]?.text ?? "" }] })),
      margin: [0, 0, 0, 10],
    })) };
  }
  const table: ContentTable = {
    table: {
      headerRows: 1,
      widths: headings.map(() => "*"),
      body: [
        headings.map((cell) => ({ ...cell, bold: true, fillColor: "#dceee6" })),
        ...rows.map((row) => headings.map((_, i) => row[i] ?? { text: "" })),
      ],
    },
    layout: {
      hLineWidth: () => 0.5,
      vLineWidth: () => 0,
      hLineColor: () => "#d9d4c8",
      paddingLeft: () => 8,
      paddingRight: () => 8,
      paddingTop: () => 5,
      paddingBottom: () => 5,
    },
    margin: [0, 0, 0, 12],
  };
  return table;
}

function tableCells(row: HtmlElement): Cell[] {
  return elements(row.children).map((cell) => {
    const { align } = cell.properties;
    return { text: inline(cell.children), alignment: align === "right" || align === "center" ? align : undefined };
  });
}

const blockTags = new Set(["p", "ul", "ol", "blockquote", "pre", "table", "hr", "h1", "h2", "h3", "h4", "h5", "h6"]);

function listItem(node: HtmlElement): Content {
  const stack: Content[] = [];
  let pending: HtmlNode[] = [];
  function flushInline() {
    const hasContent = (child: HtmlNode) => child.type !== "text" || Boolean(child.value.trim());
    const first = pending.findIndex(hasContent);
    if (first >= 0) {
      const trailing = [...pending].reverse().findIndex(hasContent);
      stack.push({ text: inline(pending.slice(first, pending.length - trailing)) });
    }
    pending = [];
  }
  for (const child of node.children) {
    if (child.type === "element" && blockTags.has(child.tagName)) {
      flushInline();
      stack.push(...blocks([child]));
    } else pending.push(child);
  }
  flushInline();
  return { stack: stack.length ? stack : [""] };
}

function blocks(nodes: HtmlNode[]): Content[] {
  return nodes.flatMap((node): Content[] => {
    if (node.type === "text" || node.type === "raw") return node.value.trim() ? [{ text: node.value }] : [];
    if (node.type !== "element") return [];
    switch (node.tagName) {
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6":
        return [{ text: inline(node.children), bold: true, fontSize: node.tagName === "h1" ? 17 : 13, margin: [0, 7, 0, 5] }];
      case "p":
        return [{ text: inline(node.children), margin: [0, 0, 0, 9] }];
      case "blockquote":
        return [{ stack: blocks(node.children), italics: true, color: "#50665f", margin: [14, 0, 0, 9] }];
      case "pre":
        return [{ text: inline(node.children), preserveLeadingSpaces: true, background: "#f3efe5", margin: [0, 0, 0, 10] }];
      case "hr":
        return [{ text: "", margin: [0, 0, 0, 8] }];
      case "ol": case "ul": {
        const items = elements(node.children).map(listItem);
        return node.tagName === "ol"
          ? [{ ol: items, start: typeof node.properties.start === "number" ? node.properties.start : undefined, margin: [0, 0, 0, 10] }]
          : [{ ul: items, margin: [0, 0, 0, 10] }];
      }
      case "table": {
        const rows = elements(node.children).flatMap((group) => elements(group.children));
        const [header, ...body] = rows;
        return header ? [pdfRulesTable(tableCells(header), body.map(tableCells))] : [];
      }
      case "section": return blocks(node.children);
      default: return [{ text: inline([node]) }];
    }
  });
}

export function pdfMarkdown(text: string) {
  return blocks(markdown.runSync(markdown.parse(text)).children);
}
