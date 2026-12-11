/**
 * 3D 模型来源解析。
 *
 * 仓库里不再保存 .glb 大文件（体积 300MB+），模型通过三条通道分发：
 *   1. 本地 public/models/<name>.glb        —— 本地开发 / 离线可用
 *   2. jsDelivr CDN（models-assets 分支）   —— 带 CORS，浏览器可直接跨域加载
 *   3. GitHub Release 附件 models-v1          —— 人工下载的最终来源
 *
 * 加载策略：按顺序逐个尝试，全部失败才回退占位体。全程不抛错、不阻塞场景。
 */

export const CDN_BASE =
  'https://cdn.jsdelivr.net/gh/hhhh124hhhh/toddler-adventure-3d@models-assets/public/models';

export const RELEASE_BASE =
  'https://github.com/hhhh124hhhh/toddler-adventure-3d/releases/download/models-v1';

/** 把 '/models/xxx.glb' 展开成候选地址列表：本地优先，CDN 次之，Release 兜底 */
export function modelCandidates(path) {
  if (!path) return [];
  if (!path.startsWith('/models/')) return [path];
  const file = path.slice('/models/'.length);
  return [path, CDN_BASE + '/' + file, RELEASE_BASE + '/' + file];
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
          console.warn('[modelSource] 模型加载失败，尝试下一个来源：' + url);
          tryNext();
        } else {
          onError?.(new Error('model load failed: ' + path));
        }
      }
    );
  };
  tryNext();
}
