import type { EryaPreviewData } from '../../shared/erya-preview-contract';
type Approval = NonNullable<EryaPreviewData['tasks'][number]['approval']>;
/** 布局只改变世界坐标；原文与尺寸供逐项核对，不把它们作为待写入字段。 */
export function CanvasLayoutPreview({ approval }: { approval: Approval }) {
  if (!approval.valid)
    return <p role="alert">选区版本或读取授权已失效，不能批量移动。请停止并重新发起。</p>;
  return (
    <section aria-label="批量布局坐标预览">
      <p>
        将同时移动这{approval.sources!.length}
        张文字便签。正文、尺寸、颜色和未选对象保持不变；以下为世界坐标。
      </p>
      <div style={{ maxWidth: '100%', overflowX: 'auto' }}>
        <table>
          <thead>
            <tr>
              <th>便签</th>
              <th>原坐标</th>
              <th>新坐标</th>
              <th>保持的尺寸</th>
            </tr>
          </thead>
          <tbody>
            {approval.sources!.map((source, index) => (
              <tr key={source.resource.resourceId}>
                <th style={{ overflowWrap: 'anywhere' }}>{source.resource.resourceId}</th>
                <td>
                  {source.geometry.x}, {source.geometry.y}
                </td>
                <td>
                  {approval.placements![index]!.x}, {approval.placements![index]!.y}
                </td>
                <td>
                  {source.geometry.width} × {source.geometry.height}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {approval.sources!.map((source) => (
        <details key={source.resource.resourceId}>
          <summary>便签 [{source.resource.resourceId}] 原文（保持不变）</summary>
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
        </details>
      ))}
    </section>
  );
}
