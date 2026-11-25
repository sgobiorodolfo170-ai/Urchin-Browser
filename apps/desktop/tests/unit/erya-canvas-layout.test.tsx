import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { stickyLayoutArgsSchema, modelPlanSchema } from '../../src/shared/erya-contract';
import { CanvasLayoutPreview } from '../../src/renderer/erya/canvas-layout-preview';
import type { EryaPreviewData } from '../../src/shared/erya-preview-contract';
type Approval = NonNullable<EryaPreviewData['tasks'][number]['approval']>;
const refs = ['a', 'b'].map((id) => ({
  resourceType: 'sticky' as const,
  scope: 'profile' as const,
  resourceId: id,
  resourceRevision: 'a'.repeat(64),
}));
const parent = {
  resourceType: 'canvas' as const,
  scope: 'profile' as const,
  resourceId: 'nb',
  resourceRevision: 'b'.repeat(64),
};
function approval(): Approval {
  return {
    id: 'approval',
    revision: 1,
    kind: 'canvas-layout',
    title: 'layout',
    folder: 'work',
    url: '',
    content: '',
    valid: true,
    sources: refs.map((resource, index) => ({
      resource,
      notebookId: 'nb',
      snapshotRevision: parent.resourceRevision,
      text: 'keep text ' + index,
      geometry: { x: 10, y: 20, width: 240, height: 180, color: 'amber' },
    })),
    placements: refs.map((resource, index) => ({ resource, x: 400 + index * 300, y: 80 })),
  };
}
describe('strict canvas layout and per-object approval', () => {
  it('accepts only bounded exact references and coordinates, with one final batch write', () => {
    const args = { resource: parent, items: approval().placements! };
    expect(stickyLayoutArgsSchema.parse(args)).toEqual(args);
    for (const items of [
      [args.items[0]!],
      [...args.items, args.items[0]!],
      [{ ...args.items[0]!, text: 'forged' }, args.items[1]!],
      [{ ...args.items[0]!, width: 999 }, args.items[1]!],
      [{ ...args.items[0]!, x: Infinity }, args.items[1]!],
      [{ ...args.items[0]!, y: 1000001 }, args.items[1]!],
    ])
      expect(() => stickyLayoutArgsSchema.parse({ ...args, items })).toThrow();
    const step = { toolId: 'sticky.layout', toolVersion: 1, arguments: args };
    expect(modelPlanSchema.parse({ schemaVersion: 1, steps: [step] }).steps).toHaveLength(1);
    expect(() => modelPlanSchema.parse({ schemaVersion: 1, steps: [step, step] })).toThrow();
  });
  it('shows the exact before/after coordinates and preserved dimensions/text for every selected sticky', () => {
    render(<CanvasLayoutPreview approval={approval()} />);
    expect(screen.getByLabelText('批量布局坐标预览')).toBeInTheDocument();
    const rows = screen.getAllByRole('row');
    expect(
      within(rows[1]!)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['10, 20', '400, 80', '240 × 180']);
    expect(
      within(rows[2]!)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['10, 20', '700, 80', '240 × 180']);
    expect(screen.getByText('keep text 0')).toBeInTheDocument();
    expect(screen.getByText('keep text 1')).toBeInTheDocument();
  });
  it('hides original source text and geometry when the approval is invalid', () => {
    render(<CanvasLayoutPreview approval={{ ...approval(), valid: false }} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('keep text 0')).toBeNull();
  });
});
