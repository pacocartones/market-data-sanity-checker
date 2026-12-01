const MS_PER_DAY = 24 * 60 * 60 * 1000

interface DatedValue {
  exDate: string
}

/** Result of {@link matchCorporateActions}: for each event, the index of its partner on the other side, or -1. */
export interface CorporateActionMatching {
  /** `matchOfA[i]` is the index in `b` matched to `a[i]`, or -1 when `a[i]` has no partner. */
  matchOfA: number[]
  /** `matchOfB[j]` is the index in `a` matched to `b[j]`, or -1 when `b[j]` has no partner. */
  matchOfB: number[]
}

interface Node {
  side: 0 | 1
  index: number
  time: number
  prev: Node | undefined
  next: Node | undefined
  matched: boolean
}

interface Candidate {
  left: Node
  right: Node
  distance: number
  position: number
}

/** Order used for candidates: the nearest pair first, then the pair whose earlier event comes first. */
function before(x: Candidate, y: Candidate): boolean {
  return x.distance < y.distance || (x.distance === y.distance && x.position < y.position)
}

/** A small binary min-heap of candidate pairs. */
class CandidateHeap {
  private readonly items: Candidate[] = []

  get size(): number {
    return this.items.length
  }

  push(item: Candidate): void {
    const items = this.items
    items.push(item)
    let child = items.length - 1
    while (child > 0) {
      const parent = (child - 1) >> 1
      if (!before(items[child]!, items[parent]!)) break
      ;[items[child], items[parent]] = [items[parent]!, items[child]!]
      child = parent
    }
  }

  pop(): Candidate | undefined {
    const items = this.items
    const top = items[0]
    const last = items.pop()
    if (items.length > 0 && last !== undefined) {
      items[0] = last
      let parent = 0
      for (;;) {
        const left = parent * 2 + 1
        const right = left + 1
        let smallest = parent
        if (left < items.length && before(items[left]!, items[smallest]!)) smallest = left
        if (right < items.length && before(items[right]!, items[smallest]!)) smallest = right
        if (smallest === parent) break
        ;[items[smallest], items[parent]] = [items[parent]!, items[smallest]!]
        parent = smallest
      }
    }
    return top
  }
}

/**
 * Matches the corporate actions of two sources one-to-one, for DIVIDEND_MISMATCH
 * and SPLIT_MISMATCH. Each event gets at most one partner on the other side.
 *
 * The rule:
 * 1. Events whose exDate does not parse never match (they are reported as
 *    missing, as before), and nothing matches when `windowDays` is negative or NaN.
 * 2. Same date first: on each date (the parsed instant), the events of `a` and
 *    of `b` are each sorted by `compare` (the event's value: amount or ratio,
 *    then its other fields). Events that compare equal are paired first (so an
 *    identical copy, a regular and a special dividend on one date included,
 *    matches itself). Then the unmatched events whose value is equal
 *    (`compareValue`), whatever their other fields: a dividend with a `type`
 *    and its copy without one, or a 4:2 and a 2:1 split. Among events of one
 *    value the other fields only order the choice: the k-th unmatched event of
 *    that value in `a` with the k-th in `b`. Then the rest are paired in that
 *    sorted order. `compare` must order by `compareValue` first.
 * 3. Then the nearest pair: among the unmatched events, the pair of one `a` and
 *    one `b` event with the smallest distance between their dates is matched,
 *    repeatedly, while it lies within the window. Ties are broken by the
 *    earlier date of the pair; when several unmatched events share each of the
 *    two dates, the pair that is adjacent in (date, `compare`) order is taken
 *    first: the last event of the earlier date with the first of the later one.
 *    That order does not look at the side or the input position, so swapping
 *    `a` and `b`, or reordering either input, gives the same pairs (events that
 *    compare equal are interchangeable).
 *
 * The window keeps the quotient comparison of the original Array.find
 * predicate, `|t_a - t_b| / MS_PER_DAY <= windowDays`: multiplying a
 * fractional day window can round a boundary below the millisecond that should
 * match (31 / MS_PER_DAY is one example).
 *
 * Complexity: O((n + m) log(n + m)) time and O(n + m) memory for n and m
 * events. The nearest unmatched pair is always adjacent in date order once
 * matched events are removed (an event between them would be nearer to one of
 * them), so only adjacent pairs enter the heap, and each match adds at most one.
 */
export function matchCorporateActions<T extends DatedValue>(
  a: readonly T[],
  b: readonly T[],
  windowDays: number,
  compare: (x: T, y: T) => number,
  compareValue: (x: T, y: T) => number,
): CorporateActionMatching {
  const matchOfA = new Array<number>(a.length).fill(-1)
  const matchOfB = new Array<number>(b.length).fill(-1)
  if (!(windowDays >= 0)) return { matchOfA, matchOfB }

  const valueOf = (node: Node): T => (node.side === 0 ? a[node.index]! : b[node.index]!)
  const nodes: Node[] = []
  const collect = (values: readonly T[], side: 0 | 1) => {
    values.forEach((value, index) => {
      const time = Date.parse(value.exDate)
      if (!Number.isNaN(time)) nodes.push({ side, index, time, prev: undefined, next: undefined, matched: false })
    })
  }
  collect(a, 0)
  collect(b, 1)
  // Date, then value; side and input index only order events that are interchangeable.
  nodes.sort((x, y) => x.time - y.time || compare(valueOf(x), valueOf(y)) || x.side - y.side || x.index - y.index)

  const pair = (x: Node, y: Node) => {
    const [nodeA, nodeB] = x.side === 0 ? [x, y] : [y, x]
    matchOfA[nodeA.index] = nodeB.index
    matchOfB[nodeB.index] = nodeA.index
    x.matched = true
    y.matched = true
  }

  // 2. Same date first.
  for (let start = 0; start < nodes.length;) {
    let end = start
    while (end < nodes.length && nodes[end]!.time === nodes[start]!.time) end += 1
    const group = nodes.slice(start, end)
    const sideA = group.filter((node) => node.side === 0)
    const sideB = group.filter((node) => node.side === 1)
    if (sideA.length > 0 && sideB.length > 0) {
      // Equal events, then equal values: a two-pointer walk over the two sorted
      // lists of unmatched events. `compare` orders by value first, so it also
      // sorts the events by `compareValue`.
      for (const same of [compare, compareValue]) {
        const openA = sideA.filter((node) => !node.matched)
        const openB = sideB.filter((node) => !node.matched)
        for (let i = 0, j = 0; i < openA.length && j < openB.length;) {
          const order = same(valueOf(openA[i]!), valueOf(openB[j]!))
          if (order < 0) i += 1
          else if (order > 0) j += 1
          else pair(openA[i++]!, openB[j++]!)
        }
      }
      const restA = sideA.filter((node) => !node.matched)
      const restB = sideB.filter((node) => !node.matched)
      for (let k = 0; k < Math.min(restA.length, restB.length); k += 1) pair(restA[k]!, restB[k]!)
    }
    start = end
  }

  // 3. Nearest pair within the window, over the events left unmatched.
  const open = nodes.filter((node) => !node.matched)
  const position = new Map<Node, number>()
  open.forEach((node, index) => {
    position.set(node, index)
    node.prev = open[index - 1]
    node.next = open[index + 1]
  })
  const heap = new CandidateHeap()
  const offer = (left: Node | undefined, right: Node | undefined) => {
    if (left === undefined || right === undefined || left.side === right.side) return
    if ((right.time - left.time) / MS_PER_DAY > windowDays) return
    heap.push({ left, right, distance: right.time - left.time, position: position.get(left)! })
  }
  for (let index = 0; index + 1 < open.length; index += 1) offer(open[index], open[index + 1])

  while (heap.size > 0) {
    const { left, right } = heap.pop()!
    if (left.matched || right.matched || left.next !== right) continue
    pair(left, right)
    const prev = left.prev
    const next = right.next
    if (prev !== undefined) prev.next = next
    if (next !== undefined) next.prev = prev
    offer(prev, next)
  }

  return { matchOfA, matchOfB }
}

/** Total order on numbers for the matching: NaN after every number, -0 equal to 0. */
export function compareNumbers(x: number, y: number): number {
  if (Number.isNaN(x)) return Number.isNaN(y) ? 0 : 1
  if (Number.isNaN(y)) return -1
  return x < y ? -1 : x > y ? 1 : 0
}

/** Order on optional strings for the matching: absent first, then code-unit order. */
export function compareText(x: string | undefined, y: string | undefined): number {
  if (x === y) return 0
  if (x === undefined) return -1
  if (y === undefined) return 1
  return x < y ? -1 : 1
}
