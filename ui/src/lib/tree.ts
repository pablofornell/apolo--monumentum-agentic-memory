// The tree of the pages. An address is a path, so one place can be a page and also have pages below it.
export interface TreePage {
  id: string;
  workspace: string;
  address: string;
}
export interface TreeRow<P> {
  /** `workspace:address`, stable while the list changes. */
  key: string;
  name: string;
  depth: number;
  page: P | null;
  children: number;
  open: boolean;
}
interface Node<P> {
  name: string;
  key: string;
  page: P | null;
  kids: Map<string, Node<P>>;
  count: number;
}

export function treeRows<P extends TreePage>(pages: readonly P[], closed: ReadonlySet<string>, withWorkspace: boolean): TreeRow<P>[] {
  const make = (name: string, key: string): Node<P> => ({ name, key, page: null, kids: new Map(), count: 0 });
  const root = make("", "");
  for (const p of pages) {
    let at = root;
    let key = `${p.workspace}:`;
    const step = (name: string, k: string) => {
      let next = at.kids.get(name);
      if (!next) at.kids.set(name, (next = make(name, k)));
      next.count++;
      at = next;
    };
    if (withWorkspace) step(p.workspace, key);
    p.address.split("/").forEach((s, i) => step(s, (key += (i ? "/" : "") + s)));
    at.page = p;
  }
  const out: TreeRow<P>[] = [];
  const walk = (n: Node<P>, depth: number) => {
    // Areas first, then single pages, each by name.
    const kids = [...n.kids.values()].sort((a, b) => +!a.kids.size - +!b.kids.size || a.name.localeCompare(b.name));
    for (const k of kids) {
      const open = k.kids.size > 0 && !closed.has(k.key);
      out.push({ key: k.key, name: k.name, depth, page: k.page, children: k.count - (k.page ? 1 : 0), open });
      if (open) walk(k, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}
