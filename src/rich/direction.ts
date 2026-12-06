/**
 * Right-to-left text in the rich editor: each block shows in the direction
 * of its own text, as in the preview (see markdown/direction.ts). Only the
 * display changes; the note's text is untouched.
 */
import type { Node } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { textDirection } from "../markdown/direction";

/** Blocks that take their own direction from their text. */
const DIRECTED = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "bullet_list",
  "ordered_list",
  "list_item",
  "table",
  "table_header",
  "table_cell",
]);

/** Each block's direction, as node decorations over `doc`. */
export function directionDecorations(doc: Node): DecorationSet {
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    const name = node.type.name;
    if (name === "code_block") {
      decos.push(Decoration.node(pos, pos + node.nodeSize, { dir: "ltr" }));
      return false;
    }
    if (!DIRECTED.has(name)) return true;
    const dir = textDirection(node.textContent);
    if (dir) decos.push(Decoration.node(pos, pos + node.nodeSize, { dir }));
    // Text blocks hold no blocks of their own.
    return !node.isTextblock;
  });
  return DecorationSet.create(doc, decos);
}

const key = new PluginKey<DecorationSet>("zukai-direction");

export const directionPlugin = $prose(
  () =>
    new Plugin<DecorationSet>({
      key,
      state: {
        init: (_, state) => directionDecorations(state.doc),
        apply: (tr, old) =>
          tr.docChanged ? directionDecorations(tr.doc) : old,
      },
      props: {
        decorations: (state) => key.getState(state),
      },
    }),
);
