import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const markdownComponents = {
  h1: ({ children }) => <h4>{children}</h4>,
  h2: ({ children }) => <h5>{children}</h5>,
  h3: ({ children }) => <h6>{children}</h6>,
  a: ({ children, href, id }) => href
    ? <a href={href} id={id} target={href.startsWith("#") ? undefined : "_blank"} rel="noreferrer">{children}</a>
    : <span>{children}</span>,
  img: ({ alt }) => <span>{alt}</span>,
  table: ({ children }) => (
    <div className="constitution-table" tabIndex={0} role="region" aria-label="Rules table">
      <table>{children}</table>
    </div>
  ),
} satisfies Components;

export default function FundRulesMarkdown({ text }: { text: string }) {
  return (
    <div className="constitution-copy">
      <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{text}</Markdown>
    </div>
  );
}
