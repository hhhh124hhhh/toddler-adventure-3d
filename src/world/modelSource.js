/**
 * 3D 模型来源解析。
 *
 * 仓库里不再保存 .glb 大文件（体积 300MB+），全部模型以 Release 附件形式发布：
 *   https://github.com/hhhh124hhhh/toddler-adventure-3d/releases/download/models-v1/<name>.glb
 *
 * 加载策略：先试本地 public/models/<name>.glb（本地开发 / 离线可用），
 * 加载失败再回退到 Release 附件地址。全程不抛错、不阻塞场景。
 */

export const RELEASE_BASE =
  'https://github.com/hhhh124hhhh/toddler-adventure-3d/releases/download/models-v1';

/** 把 '/models/xxx.glb' 展开成候选地址列表：本地优先，Release 兜底 */
export function modelCandidates(path) {
  if (!path) return [];
  if (!path.startsWith('/models/')) return [path];
  return [path, RELEASE_BASE + path.slice('/models'.length)];
}

/**
 * 依次尝试候选地址加载 GLB。
 * @param {any} loader THREE.GLTFLoader
 * @param {string} path 形如 '/models/xxx.glb'
 * @param {(gltf:any, url:string)=>void} onLoad
 * @param {(err:any)=>void} onError 所有候选都失败时调用
 */
export function loadGlb(loader, path, onLoad, onError) {
  const candidates = modelCandidates(path);
  if (!candidates.length) {
    onError?.(new Error('empty model path'));
    return;
  }
  let i = 0;
  const tryNext = () => {
    if (i >= candidates.length) {
      onError?.(new Error('model load failed: ' + path));
      return;
    }
    const url = candidates[i++];
    loader.load(
      url,
      (gltf) => onLoad(gltf, url),
      undefined,
      () => {
        if (i < candidates.length) {
          console.warn('[modelSource] 本地模型缺失，回退 Release：' + url);
          tryNext();
        } else {
          onError?.(new Error('model load failed: ' + path));
        }
      }
    );
  };
  tryNext();
}
