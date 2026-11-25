import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import {
  stickyCreateArgsSchema,
  stickyUpdateArgsSchema,
  stickyMoveArgsSchema,
} from '../../src/shared/erya-contract';
import { parseEryaModelPlan } from '../../src/main/erya/registry';
import { CanvasChangePreview } from '../../src/renderer/erya/canvas-preview';
import type { EryaPreviewData } from '../../src/shared/erya-preview-contract';
type Approval = NonNullable<EryaPreviewData['tasks'][number]['approval']>;
const geometry = { x: 10, y: 20, width: 240, height: 180, color: 'amber' as const };
describe('Erya strict canvas and preview', () => {
  it('shows each approved summary source without treating it as overwritten content', () => {
    const sources = ['first', 'second'].map((id) => ({
      resource: {
        resourceType: 'sticky' as const,
        scope: 'profile' as const,
        resourceId: id,
        resourceRevision: 'a'.repeat(64),
      },
      notebookId: 'nb',
      snapshotRevision: 'b'.repeat(64),
      text: 'source ' + id,
      geometry,
    }));
    render(
      <CanvasChangePreview
        approval={{
          id: 'approval',
          revision: 1,
          title: 'summary',
          folder: 'work',
          url: '',
          kind: 'sticky-summary',
          valid: true,
          sources,
          content: 'summary text',
          afterGeometry: { ...geometry, x: 600 },
        }}
      />,
    );
    expect(screen.getByLabelText('总结来源便签')).toBeInTheDocument();
    expect(screen.getByText('source first')).toBeInTheDocument();
    expect(screen.getByText('source second')).toBeInTheDocument();
    expect(screen.getByText('将新建一张总结便签，以下来源保持不变：')).toBeInTheDocument();
    expect(screen.queryByText('原便签文本：')).toBeNull();
  });
  it('rejects paths, nonfinite/out-of-range geometry and combined text/movement changes', () => {
    const resource = {
      resourceType: 'canvas',
      scope: 'profile',
      resourceId: 'nb',
      resourceRevision: 'a'.repeat(64),
    };
    const create = { resource, text: 'new text', ...geometry };
    expect(stickyCreateArgsSchema.parse(create)).toEqual(create);
    for (const extra of [
      { filePath: 'C:\\secret' },
      { imagePath: 'C:\\secret' },
      { x: Infinity },
      { y: NaN },
      { x: 1000001 },
      { width: 4000 },
      { height: 20 },
    ])
      expect(() => stickyCreateArgsSchema.parse({ ...create, ...extra })).toThrow();
    const existing = {
      resource: { ...resource, resourceType: 'sticky' },
      notebookId: 'nb',
      expectedSnapshotRevision: 'a'.repeat(64),
    };
    const update = { ...existing, text: 'updated' },
      move = { ...existing, x: -50, y: 80 };
    expect(stickyUpdateArgsSchema.parse(update)).toEqual(update);
    expect(stickyMoveArgsSchema.parse(move)).toEqual(move);
    expect(() => stickyUpdateArgsSchema.parse({ ...update, x: 10 })).toThrow();
    expect(() => stickyMoveArgsSchema.parse({ ...move, text: 'hidden update' })).toThrow();
    expect(() =>
      stickyCreateArgsSchema.parse({ ...create, resource: { ...resource, scope: 'workspace' } }),
    ).toThrow();
    expect(() =>
      parseEryaModelPlan({
        schemaVersion: 1,
        steps: [
          { toolId: 'sticky.update', toolVersion: 1, arguments: update },
          { toolId: 'sticky.move', toolVersion: 1, arguments: move },
        ],
      }),
    ).toThrow();
  });
  it.each(['sticky-create', 'sticky-update', 'sticky-move'] as const)(
    'renders exact before/after geometry and text for %s',
    (kind) => {
      const approval: Approval = {
        id: 'approval',
        revision: 1,
        title: 'change',
        url: '',
        folder: 'work',
        kind,
        valid: true,
        beforeContent: 'old text',
        content: kind === 'sticky-move' ? 'old text' : 'new text',
        beforeGeometry: geometry,
        afterGeometry: kind === 'sticky-update' ? geometry : { ...geometry, x: -50, y: 80 },
      };
      render(<CanvasChangePreview approval={approval} />);
      expect(screen.getAllByText('琥珀色').length).toBeGreaterThan(0);
      const rows = screen.getAllByRole('row');
      expect(
        within(rows[1]!)
          .getAllByRole('cell')
          .map((cell) => cell.textContent),
      ).toEqual([
        kind === 'sticky-create' ? '新增' : '10',
        kind === 'sticky-update' ? '10' : '-50',
      ]);
      expect(
        within(rows[3]!)
          .getAllByRole('cell')
          .map((cell) => cell.textContent),
      ).toEqual([kind === 'sticky-create' ? '新增' : '240', '240']);
      if (kind === 'sticky-move')
        expect(screen.getByText('移动后文本保持不变：')).toBeInTheDocument();
    },
  );
  it('hides original text and geometry when authority or revisions are invalid', () => {
    render(
      <CanvasChangePreview
        approval={{
          id: 'approval',
          revision: 1,
          title: 'invalid',
          folder: 'work',
          url: '',
          kind: 'sticky-update',
          valid: false,
          beforeContent: 'PRIVATE ORIGINAL',
          beforeGeometry: geometry,
          afterGeometry: geometry,
          content: 'proposed',
        }}
      />,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('PRIVATE ORIGINAL')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
