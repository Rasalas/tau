import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import type { Terminal } from "@xterm/xterm";
import type { ISearchResultChangeEvent, SearchAddon } from "@xterm/addon-search";
import { terminalNavigation } from "./keys.js";

const HIGHLIGHT_LIMIT = 500;
const decorations = {
  matchBorder: "#b78d38", matchOverviewRuler: "#b78d38",
  activeMatchBorder: "#ee9b13", activeMatchColorOverviewRuler: "#ee9b13",
};

/** Search the renderer's existing scrollback. No shell input or extra copy of the output. */
export function TerminalFind({ terminal, request, mac, close }: {
  terminal: Terminal;
  request: number;
  mac: boolean;
  close(): void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(() => {
    const selection = terminal.getSelection();
    return selection.length <= 256 && !/[\r\n]/u.test(selection) ? selection : "";
  });
  const [search, setSearch] = useState<SearchAddon>();
  const [results, setResults] = useState<ISearchResultChangeEvent>();
  const [failed, setFailed] = useState(false);
  useEffect(() => { field.current?.select(); }, [request]);
  useEffect(() => {
    let disposed = false;
    let addon: SearchAddon | undefined;
    void import("@xterm/addon-search").then(({ SearchAddon }) => {
      if (disposed) return;
      addon = new SearchAddon({ highlightLimit: HIGHLIGHT_LIMIT });
      terminal.loadAddon(addon);
      addon.onDidChangeResults(setResults);
      setSearch(addon);
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; addon?.dispose(); };
  }, [terminal]);
  useEffect(() => {
    if (!search) return;
    if (!query) {
      search.clearDecorations();
      terminal.clearSelection();
      setResults(undefined);
      return;
    }
    search.findNext(query, { incremental: true, decorations });
  }, [query, search, terminal]);

  const step = (reverse: boolean) => {
    if (!search || !query) return;
    if (reverse) search.findPrevious(query, { decorations });
    else search.findNext(query, { decorations });
  };
  const dismiss = () => {
    terminal.clearSelection();
    close();
    terminal.focus();
  };
  const count = results?.resultCount ?? 0;
  const position = results && results.resultIndex >= 0 ? `${results.resultIndex + 1} / ` : "";
  const handleKey = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") { event.preventDefault(); dismiss(); }
    else if (terminalNavigation(event.nativeEvent, mac, false) === "find") { event.preventDefault(); field.current?.select(); }
    else if (event.key === "Enter" && event.target === field.current) { event.preventDefault(); step(event.shiftKey); }
  };
  return (
    <div role="search" aria-label="Terminal output" className="terminal-find" data-keybinding-context="terminal">
      <Search size={14} aria-hidden />
      <input ref={field} onKeyDown={handleKey} autoFocus aria-label="Find in terminal" placeholder="Find in terminal" value={query} spellCheck={false} onChange={(event) => setQuery(event.target.value)} />
      <span role="status">{failed ? "Unavailable" : query && results ? count ? `${position}${count}${count >= HIGHLIGHT_LIMIT ? "+" : ""}` : "No results" : ""}</span>
      <button type="button" onKeyDown={handleKey} className="terminal-pane-button" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!query || !search} onClick={() => step(true)}><ChevronUp size={15} /></button>
      <button type="button" onKeyDown={handleKey} className="terminal-pane-button" aria-label="Next match" title="Next match (Enter)" disabled={!query || !search} onClick={() => step(false)}><ChevronDown size={15} /></button>
      <button type="button" onKeyDown={handleKey} className="terminal-pane-button" aria-label="Close terminal search" title="Close (Esc)" onClick={dismiss}><X size={14} /></button>
    </div>
  );
}
