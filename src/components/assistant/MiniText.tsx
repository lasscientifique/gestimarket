import type { ReactNode } from "react";

/** **gras** dans une ligne ; tout le reste est du texte simple (rien n'est interprété comme du HTML). */
function inline(s: string): ReactNode[] {
  return s.split(/\*\*([^*]+)\*\*/).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part.replace(/`([^`]+)`/g, "$1").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")));
}

/** Texte court avec listes, gras et petits tableaux : réponses de l'assistant et fiches du mode d'emploi. */
export function MiniText({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let items: { n: string; body: string }[] = [];
  let rows: string[][] = [];
  const flush = () => {
    if (items.length) {
      const numbered = /^\d/.test(items[0].n);
      const lis = items.map((i, k) => <li key={k}>{inline(i.body)}</li>);
      out.push(numbered ? <ol key={out.length} start={parseInt(items[0].n, 10)}>{lis}</ol> : <ul key={out.length}>{lis}</ul>);
      items = [];
    }
    if (rows.length) {
      out.push(
        <table key={out.length} className="ai-table">
          <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{inline(c)}</td>)}</tr>)}</tbody>
        </table>,
      );
      rows = [];
    }
  };
  for (const line of text.split("\n")) {
    const li = /^\s*(\d+\.|[-•*])\s+(.*)$/.exec(line);
    if (li) {
      if (rows.length || (items.length && /^\d/.test(items[0].n) !== /^\d/.test(li[1]))) flush();
      items.push({ n: li[1], body: li[2] });
    } else if (/^\s*\|/.test(line)) {
      if (items.length) flush();
      if (!/^[\s|:-]+$/.test(line)) rows.push(line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
    } else {
      flush();
      const t = line.replace(/^#+\s*/, "").replace(/^>\s*/, "").trim();
      if (t) out.push(<p key={out.length}>{/^#+\s/.test(line) ? <strong>{inline(t)}</strong> : inline(t)}</p>);
    }
  }
  flush();
  return <div className="ai-text">{out}</div>;
}
