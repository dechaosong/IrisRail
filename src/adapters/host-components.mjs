// A DOM node can point at either half of React's tree. Only use the committed
// path, including after a row, a background tab or a whole viewport is reused.
export function hostComponents(node) {
  const key = Object.keys(node).find(key => key.startsWith("__reactFiber$"));
  let fiber = node[key];
  const path = [], components = [];
  while (fiber?.return) { path.push(fiber); fiber = fiber.return; }
  let current = fiber?.stateNode?.current;
  if (!current) return [];
  for (const child of path.reverse()) {
    current = current.child;
    while (current && current !== child && current !== child.alternate) current = current.sibling;
    if (!current) return [];
    if (current.memoizedProps) components.push(current);
  }
  return components.reverse();
}
