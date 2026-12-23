import { useSyncExternalStore } from 'react'

export const PRO_MODE_STORAGE_KEY = 'interviewlab.proMode'
export const AVATARS_STORAGE_KEY = 'interviewlab.avatars'
export type AvatarRole = 'self' | 'interviewer'
export const DEFAULT_AVATARS = { self: 'self-youth', interviewer: 'interviewer-formal' }
export const presets = {
  self: [
    { id: 'self-youth', label: '活力蓝' }, { id: 'self-bob', label: '清爽女生' },
    { id: 'self-glasses', label: '极客眼镜' }, { id: 'self-warm', label: '阳光暖橙' },
    { id: 'self-minimal', label: '极简徽章' },
  ],
  interviewer: [
    { id: 'interviewer-formal', label: '资深面试官' }, { id: 'interviewer-woman', label: '女面试官' },
    { id: 'interviewer-architect', label: '首席架构师' }, { id: 'interviewer-coach', label: 'AI 导师' },
    { id: 'interviewer-hr', label: '温和 HR' },
  ],
}
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function notify() {
  document.documentElement.dataset.mode = proMode ? 'pro' : 'default'
  listeners.forEach(listener => listener())
}
function read(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}
let proMode = read(PRO_MODE_STORAGE_KEY) !== 'false'
export const getProMode = () => proMode
export const useProMode = () => useSyncExternalStore(subscribe, getProMode)
export function setProMode(next: boolean) {
  proMode = next
  try { localStorage.setItem(PRO_MODE_STORAGE_KEY, String(next)) } catch { /* Current tab only. */ }
  notify()
}
export function isCustomAvatar(value: string) {
  return value.length <= 200000 && /^data:image\/(webp|jpeg|png);base64,[a-z0-9+/]+=*$/i.test(value)
}
function valid(role: AvatarRole, value: unknown) {
  return typeof value === 'string' && (presets[role].some(item => item.id === value) || isCustomAvatar(value))
    ? value : DEFAULT_AVATARS[role]
}
function readAvatars() {
  try {
    const saved = JSON.parse(read(AVATARS_STORAGE_KEY) ?? '{}')
    return { self: valid('self', saved?.self), interviewer: valid('interviewer', saved?.interviewer) }
  } catch { return DEFAULT_AVATARS }
}
let avatars = readAvatars()
export const getAvatar = (role: AvatarRole) => avatars[role]
export const useAvatar = (role: AvatarRole) => useSyncExternalStore(subscribe, () => getAvatar(role))
export function setAvatar(role: AvatarRole, value: string) {
  const next = { ...avatars, [role]: valid(role, value) }
  try { localStorage.setItem(AVATARS_STORAGE_KEY, JSON.stringify(next)) }
  catch { throw new Error('无法保存头像，请检查浏览器存储权限或可用空间。') }
  avatars = next
  notify()
}
export const resetAvatar = (role: AvatarRole) => setAvatar(role, DEFAULT_AVATARS[role])
notify()
window.addEventListener('storage', event => {
  if (event.key === PRO_MODE_STORAGE_KEY || !event.key) proMode = read(PRO_MODE_STORAGE_KEY) !== 'false'
  if (event.key === AVATARS_STORAGE_KEY || !event.key) avatars = readAvatars()
  notify()
})

export async function compressAvatarImage(file: File) {
  if (!file.type.startsWith('image/') || file.size > 10 * 1024 * 1024) throw new Error('请选择不超过 10 MB 的图片。')
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode().catch(() => { throw new Error('无法读取图片，请更换图片格式。') })
    const size = Math.min(image.naturalWidth, image.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 192
    const ctx = canvas.getContext('2d')
    if (!ctx || !size) throw new Error('无法处理该图片。')
    ctx.drawImage(image, (image.naturalWidth - size) / 2, (image.naturalHeight - size) / 2, size, size, 0, 0, 192, 192)
    const webp = canvas.toDataURL('image/webp', .85)
    const result = webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', .85)
    if (!isCustomAvatar(result)) throw new Error('图片压缩失败，请换一张图片。')
    return result
  } finally { URL.revokeObjectURL(url) }
}
