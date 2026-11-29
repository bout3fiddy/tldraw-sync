// Three matched pen workloads. The study board stacks eight annotated topic sheets in the same
// page space. Choosing Load paints exactly the same 24 four-part cards as the unfiltered board.
const topics = ['Cells', 'Load', 'Energy', 'Flow', 'Signals', 'Cycles', 'Heat', 'Waves']

export function ink_sheet(name: string | undefined) {
  if (name !== 'ink-plain' && name !== 'ink-tabs' && name !== 'ink-study') return null

  const plain = name === 'ink-plain'
  const options = topics.map((label, i) => ({ value: `t${i}`, label }))
  const controls = plain ? [] : [{ id: 'topic', kind: 'choice', label: 'Topic', options }]
  const elements: Record<string, unknown>[] = []

  for (const { value, label } of options) {
    if (name !== 'ink-study' && value !== 't1') continue

    const mark = plain ? {} : { visible_when: [{ control: 'topic', values: [value] }] }

    for (let slot = 0; slot < 24; slot++) {
      const x = 90 + (slot % 4) * 178
      const y = 165 + Math.floor(slot / 4) * 146
      const id = `${value}-${slot}`
      elements.push(
        { type: 'geo', id, x, y, w: 166, h: 128, dash: 'solid', ...mark },
        {
          type: 'text',
          id: `${id}-title`,
          x: x + 8,
          y: y + 6,
          size: 's',
          text: `${label} / ${slot + 1}`,
          font: 'sans',
          ...mark,
          ...(!plain && { on_tap: { control: 'topic', value } }),
        },
        {
          type: 'text',
          id: `${id}-note`,
          x: x + 8,
          y: y + 40,
          size: 's',
          text: 'Rate vs. time',
          font: 'sans',
          ...mark,
        },
        {
          type: 'path',
          id: `${id}-plot`,
          color: 'blue',
          ...mark,
          points: [
            [x + 8, y + 115],
            [x + 43, y + 78],
            [x + 80, y + 103],
            [x + 149, y + 82],
          ],
        },
      )
    }
  }

  return { form: 'drawing' as const, controls, elements }
}
