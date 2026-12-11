/**
 * unplugin-icons custom compiler: turns an iconify SVG string into a plain
 * data module (`IconData`) that the `Icon` view function renders with
 * Effect UI's SVG builders. Effect UI has no raw-HTML escape hatch, and this
 * keeps icons CSP-safe (no innerHTML).
 */
type Node = {
  readonly tag: string
  readonly attrs: Record<string, string>
  readonly children: Array<Node>
}

const tagPattern = /<\s*(\/)?\s*([a-zA-Z][\w-]*)([^>]*?)(\/)?\s*>/g
const attrPattern = /([a-zA-Z_:][\w:.-]*)\s*=\s*"([^"]*)"/g

const parseAttrs = (source: string): Record<string, string> => {
  const attrs: Record<string, string> = {}
  for (const match of source.matchAll(attrPattern)) attrs[match[1]!] = match[2]!
  return attrs
}

export const parseSvg = (svg: string): Node => {
  const root: Node = { tag: "root", attrs: {}, children: [] }
  const stack: Array<Node> = [root]
  for (const match of svg.matchAll(tagPattern)) {
    const [, closing, tag, rest, selfClosing] = match
    if (closing) {
      stack.pop()
      continue
    }
    const node: Node = { tag: tag!, attrs: parseAttrs(rest ?? ""), children: [] }
    stack[stack.length - 1]!.children.push(node)
    if (!selfClosing) stack.push(node)
  }
  const svgNode = root.children[0]
  if (svgNode === undefined || svgNode.tag !== "svg") throw new Error("Expected an <svg> root")
  return svgNode
}

export const solarIconCompiler = {
  compiler: (svg: string, collection: string, icon: string) => {
    const node = parseSvg(svg)
    const data = {
      name: `${collection}:${icon}`,
      viewBox: node.attrs["viewBox"] ?? "0 0 24 24",
      nodes: node.children
    }
    return `export default ${JSON.stringify(data)}`
  }
}
