import {
  canvasSelectionRefsSchema,
  resourceRefSchema,
  selectedStickyListContextSchema,
} from '../../shared/erya-contract';
import type { EryaResourceRef } from '../../shared/erya-contract';
import type { NotebookDomain } from '../settings/notebook-domain';
/** 同一同步快照内校验完整选区；不截断、不混入媒体、不写回来源。 */
export function readCanvasSelection(
  notebooks: NotebookDomain,
  rawCanvas: EryaResourceRef,
  rawSources: EryaResourceRef[],
  authorized: () => boolean,
) {
  const canvas = resourceRefSchema.parse(rawCanvas),
    sources = canvasSelectionRefsSchema.parse(rawSources);
  if (canvas.resourceType !== 'canvas' || canvas.scope !== 'profile')
    throw Error('PERMISSION_DENIED');
  const selected = notebooks.collaboration.readSelection(
    canvas.resourceId,
    [],
    sources.map((ref) => ref.resourceId),
    authorized,
  );
  if (selected.snapshotRevision !== canvas.resourceRevision) throw Error('REVISION_CONFLICT');
  const items = sources.map((resource, index) => {
    const item = selected.stickies[index]!;
    if (item.media || item.revision !== resource.resourceRevision) throw Error('REVISION_CONFLICT');
    return {
      resource,
      notebookId: canvas.resourceId,
      snapshotRevision: selected.snapshotRevision,
      text: item.text,
      geometry: {
        x: item.x,
        y: item.y,
        width: item.width,
        height: item.height,
        color: item.color,
      },
    };
  });
  if (items.reduce((sum, item) => sum + item.text.length, 0) > 16000) throw Error('SOURCE_LIMIT');
  return selectedStickyListContextSchema.parse(items);
}
