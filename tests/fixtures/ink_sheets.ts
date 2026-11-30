// Three matched pen workloads. The study board stacks eight annotated topic sheets in the same
// page space. Choosing Load paints exactly the same 24 four-part cards as the unfiltered board.
const topics = ['Cells', 'Load', 'Energy', 'Flow', 'Signals', 'Cycles', 'Heat', 'Waves']

export function ink_sheet(name: string | undefined) {
  const contact = name?.startsWith('contact-')

  if (!contact && name !== 'ink-plain' && name !== 'ink-tabs' && name !== 'ink-study') return null

  const plain = name === 'ink-plain' || name === 'contact-blank' || name === 'contact-plain'
  const options = topics.map((label, i) => ({ value: `t${i}`, label }))
  const controls = plain ? [] : [{ id: 'topic', kind: 'choice', label: 'Topic', options }]
  const elements: Record<string, unknown>[] = []

  for (const { value, label } of options) {
    const hidden = value !== 't1'
    const dense = name === 'ink-study' || name?.includes('dense')

    if (hidden && !dense) continue

    if (!hidden && name?.includes('blank')) continue

    const mark = plain ? {} : { visible_when: [{ control: 'topic', values: [value] }] }

    for (let slot = 0; slot < (contact ? 20 : 24); slot++) {
      const x = 90 + (slot % 4) * 178
      const y = 165 + Math.floor(slot / 4) * 146
      const id = `${value}-${slot}`

      if (contact && slot % 4 === 1) {
        elements.push({ type: 'arrow', id: `${id}-link`, from: `${value}-${slot - 1}`, to: id })
      }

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
          points:
            hidden && name?.includes('points')
              ? Array.from({ length: 60 }, (_, i) => [
                  x + i * 2,
                  y + 95 + Math.round(15 * Math.sin(i)),
                ])
              : [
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
