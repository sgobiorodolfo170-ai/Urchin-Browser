import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import { NoteChangePreview } from './note-diff';
type Approval = NonNullable<EryaPreviewData['tasks'][number]['approval']>;
const labels = { x: '横坐标', y: '纵坐标', width: '宽度', height: '高度', color: '颜色' };
const colors = { amber: '琥珀色', pink: '粉色', sky: '天蓝色', emerald: '翠绿色', violet: '紫色' };
/** 文字与布局分别展示；不是整个画布的替换或渲染截图。 */
export function CanvasChangePreview({ approval }: { approval: Approval }) {
  if (!approval.valid) return <p role="alert">原便签版本或读取授权已失效。请停止并重新发起。</p>;
  const creating = approval.kind === 'sticky-create' || approval.kind === 'sticky-summary';
  return (
    <div aria-label="便签改动预览">
      {approval.kind === 'sticky-summary' && (
        <section aria-label="总结来源便签">
          <p>将新建一张总结便签，以下来源保持不变：</p>
          {approval.sources?.map((source) => (
            <details key={source.resource.resourceId} open>
              <summary>来源便签 [{source.resource.resourceId}]</summary>
              <pre
                style={{
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                  maxHeight: 120,
                  overflow: 'auto',
                }}
              >
                {source.text}
              </pre>
              <p>
                位置：{source.geometry.x}, {source.geometry.y}；尺寸：{source.geometry.width} ×{' '}
                {source.geometry.height}
              </p>
            </details>
          ))}
        </section>
      )}
      <p>世界坐标与尺寸（与视口缩放无关）：</p>
      <table>
        <thead>
          <tr>
            <th>字段</th>
            <th>原值</th>
            <th>审批后</th>
          </tr>
        </thead>
        <tbody>
          {(['x', 'y', 'width', 'height', 'color'] as const).map((field) => (
            <tr key={field}>
              <th>{labels[field]}</th>
              <td>
                {creating
                  ? '新增'
                  : field === 'color' && approval.beforeGeometry
                    ? colors[approval.beforeGeometry.color]
                    : approval.beforeGeometry?.[field]}
              </td>
              <td>
                {field === 'color' && approval.afterGeometry
                  ? colors[approval.afterGeometry.color]
                  : approval.afterGeometry?.[field]}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!creating && (
        <>
          <p>原便签文本：</p>
          <pre
            style={{
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              maxHeight: 180,
              overflow: 'auto',
            }}
          >
            {approval.beforeContent}
          </pre>
        </>
      )}
      {approval.kind === 'sticky-update' && (
        <NoteChangePreview before={approval.beforeContent!} after={approval.content!} />
      )}
      <p>{approval.kind === 'sticky-move' ? '移动后文本保持不变：' : '审批后的完整文本：'}</p>
    </div>
  );
}
