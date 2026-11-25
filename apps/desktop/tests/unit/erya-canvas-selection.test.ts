// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { NotebookDomain, notebookRevision } from '../../src/main/settings/notebook-domain';
import { readCanvasSelection } from '../../src/main/erya/canvas-selection';
import { canvasSelectionRefsSchema } from '../../src/shared/erya-contract';
import { previewError } from '../../src/renderer/erya/preview-client';
function fixture() {
  const state = {
    notebooks: [
      { id: 'nb', name: 'work', createdAt: 1 },
      { id: 'other', name: 'other', createdAt: 1 },
    ],
    notes: [],
    tasks: [],
    stickies: ['a', 'b', 'c', 'd', 'e'].map((id) => ({
      id,
      notebookId: 'nb',
      text: 'text ' + id,
      x: 10,
      y: 20,
      width: 240,
      height: 180,
      color: 'amber',
      createdAt: 1,
      updatedAt: 1,
    })),
    images: [],
  };
  const domain = new NotebookDomain({
    get: () => state,
    set: () => {
      throw Error('unexpected write');
    },
  });
  const canvas = {
    resourceType: 'canvas' as const,
    scope: 'profile' as const,
    resourceId: 'nb',
    resourceRevision: notebookRevision(state),
  };
  const refs = domain.collaboration
    .listStickies(() => true)
    .map((item) => ({
      resourceType: 'sticky' as const,
      scope: 'profile' as const,
      resourceId: item.id,
      resourceRevision: item.revision,
    }));
  return { state, domain, canvas, refs };
}
describe('bounded exact canvas selection', () => {
  it('preserves explicit order and rejects duplicate, undersized or oversized groups', () => {
    const f = fixture();
    expect(
      readCanvasSelection(f.domain, f.canvas, [f.refs[1]!, f.refs[0]!], () => true).map(
        (item) => item.text,
      ),
    ).toEqual(['text b', 'text a']);
    for (const refs of [[f.refs[0]!], [f.refs[0]!, f.refs[0]!], f.refs])
      expect(() => canvasSelectionRefsSchema.parse(refs)).toThrow();
  });
  it('rejects foreign parents, stale resources, media and revocation without returning data', () => {
    const f = fixture();
    expect(() => readCanvasSelection(f.domain, f.canvas, f.refs.slice(0, 2), () => false)).toThrow(
      'PERMISSION_DENIED',
    );
    let checks = 0;
    expect(() =>
      readCanvasSelection(f.domain, f.canvas, f.refs.slice(0, 2), () => ++checks === 1),
    ).toThrow('PERMISSION_DENIED');
    expect(() =>
      readCanvasSelection(
        f.domain,
        { ...f.canvas, resourceType: 'task-list' },
        f.refs.slice(0, 2),
        () => true,
      ),
    ).toThrow('PERMISSION_DENIED');
    expect(() =>
      readCanvasSelection(
        f.domain,
        f.canvas,
        [{ ...f.refs[0]!, resourceRevision: 'b'.repeat(64) }, f.refs[1]!],
        () => true,
      ),
    ).toThrow('REVISION_CONFLICT');
    f.state.stickies[0]!.notebookId = 'other';
    expect(() =>
      readCanvasSelection(
        f.domain,
        { ...f.canvas, resourceRevision: notebookRevision(f.state) },
        f.refs.slice(0, 2),
        () => true,
      ),
    ).toThrow('NOTEBOOK_NOT_FOUND');
    f.state.stickies[0]!.notebookId = 'nb';
    Object.assign(f.state.stickies[0]!, { imagePath: 'C:\\private\\secret.png' });
    const mediaRefs = f.domain.collaboration
      .listStickies(() => true)
      .slice(0, 2)
      .map((item) => ({ ...f.refs[0]!, resourceId: item.id, resourceRevision: item.revision }));
    expect(() =>
      readCanvasSelection(
        f.domain,
        { ...f.canvas, resourceRevision: notebookRevision(f.state) },
        mediaRefs,
        () => true,
      ),
    ).toThrow('REVISION_CONFLICT');
  });
  it('bounds total source text without truncation and detects changes during final permission checks', () => {
    const f = fixture();
    f.state.stickies[0]!.text = 'x'.repeat(9000);
    f.state.stickies[1]!.text = 'y'.repeat(9000);
    const refs = f.domain.collaboration
      .listStickies(() => true)
      .slice(0, 2)
      .map((item) => ({ ...f.refs[0]!, resourceId: item.id, resourceRevision: item.revision }));
    expect(() =>
      readCanvasSelection(
        f.domain,
        { ...f.canvas, resourceRevision: notebookRevision(f.state) },
        refs,
        () => true,
      ),
    ).toThrow('SOURCE_LIMIT');
    expect(previewError(Error('SOURCE_LIMIT'))).toContain('16000');
    expect(f.state.stickies[0]!.text).toHaveLength(9000);
    expect(f.state.stickies[1]!.text).toHaveLength(9000);
    const g = fixture();
    let checks = 0;
    expect(() =>
      readCanvasSelection(g.domain, g.canvas, g.refs.slice(0, 2), () => {
        if (++checks === 2) g.state.stickies[0]!.text = 'concurrent';
        return true;
      }),
    ).toThrow('REVISION_CONFLICT');
  });
});
