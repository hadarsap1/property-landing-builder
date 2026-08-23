'use client'

import { useRef, useState } from 'react'
import type { PropertyProject, StoredImage } from '@/types/project'

interface StepProps {
  project: PropertyProject
  onChange: (partial: Partial<PropertyProject>) => void
  /** Functional update — safe for parallel uploads resolving out of order. */
  onImagesChange: (updater: (images: StoredImage[]) => StoredImage[]) => void
  /** Scopes anonymous uploads to the listing being built. */
  listingId?: string | null
}

const MAX_IMAGES = 10

// Resize and return a JPEG Blob ready for upload
async function resizeToBlob(file: File): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      const max = 1200
      let { width, height } = img
      if (width > max || height > max) {
        if (width > height) { height = (height / width) * max; width = max }
        else { width = (width / height) * max; height = max }
      }
      const canvas = document.createElement('canvas')
      canvas.width = width; canvas.height = height
      canvas.getContext('2d')!.drawImage(img, 0, 0, width, height)
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), 'image/jpeg', 0.82)
      URL.revokeObjectURL(url)
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image load failed')) }
    img.src = url
  })
}

// Fallback: resize and return base64 DataURL
async function resizeToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      const max = 800
      let { width, height } = img
      if (width > max || height > max) {
        if (width > height) { height = (height / width) * max; width = max }
        else { width = (width / height) * max; height = max }
      }
      const canvas = document.createElement('canvas')
      canvas.width = width; canvas.height = height
      canvas.getContext('2d')!.drawImage(img, 0, 0, width, height)
      resolve(canvas.toDataURL('image/jpeg', 0.6))
      URL.revokeObjectURL(url)
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image load failed')) }
    img.src = url
  })
}

async function putBlob(blob: Blob, filename: string, listingId?: string | null): Promise<string> {
  const fd = new FormData()
  fd.append('file', new File([blob], filename, { type: 'image/jpeg' }))
  const qs = listingId ? `?listingId=${encodeURIComponent(listingId)}` : ''
  const res = await fetch(`/api/blob/upload${qs}`, { method: 'POST', body: fd })
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    throw new Error(body.error ?? 'העלאת התמונה נכשלה')
  }
  const { url } = (await res.json()) as { url: string }
  return url
}

type UploadResult =
  | { uploaded: true; url: string }
  | { uploaded: false; url: string; error: string }

/**
 * Upload to Blob storage and fall back to an inline base64 copy so the wizard
 * preview keeps working. Only the uploaded form can be published, so the caller
 * flags the fallback for the user.
 */
async function uploadImage(file: File, listingId?: string | null): Promise<UploadResult> {
  const jpegName = file.name.replace(/\.[^.]+$/, '') + '.jpg'
  let error = 'העלאת התמונה נכשלה'
  try {
    const blob = await resizeToBlob(file)
    return { uploaded: true, url: await putBlob(blob, jpegName, listingId) }
  } catch (err: unknown) {
    if (err instanceof Error && err.message) error = err.message
  }
  try {
    return { uploaded: false, url: await resizeToDataUrl(file), error }
  } catch {
    return { uploaded: false, url: '', error }
  }
}

const GALLERY_OPTIONS: { value: PropertyProject['galleryType']; label: string }[] = [
  { value: 'grid', label: 'גלריה' },
  { value: 'manual-carousel', label: 'קרוסלה ידנית' },
  { value: 'auto-3s', label: 'קרוסלה אוטומטית (3 שניות)' },
  { value: 'auto-5s', label: 'קרוסלה אוטומטית (5 שניות)' },
  { value: 'auto-7s', label: 'קרוסלה אוטומטית (7 שניות)' },
]

const PHOTO_TIPS = [
  { icon: '☀️', tip: 'צלם ביום עם אור טבעי — פתח וילונות וסגור תאורה מלאכותית' },
  { icon: '📐', tip: 'הכנס את כל החדר בפריים — עמוד בפינה ותצלם לכיוון האלכסון' },
  { icon: '🧹', tip: 'פנה וסדר לפני צילום — הוצא פריטים אישיים ועודפי ריהוט' },
  { icon: '✨', tip: 'לחץ על "שפר" על כל תמונה לשדרוג בהירות ורוויה אוטומטי' },
  { icon: '⭐', tip: 'בחר כתמונה ראשית את הנוף/חדר הכי מרשים — היא תמשוך קוראים' },
]

export default function Step4({ project, onChange, onImagesChange, listingId }: StepProps) {
  const [tipsOpen, setTipsOpen] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [draggedIdx, setDraggedIdx] = useState<number | null>(null)
  const [uploadingIds, setUploadingIds] = useState<Set<string>>(new Set())
  const [failedIds, setFailedIds] = useState<Set<string>>(new Set())
  const [enhancing, setEnhancing] = useState<Record<string, boolean>>({})
  const [notice, setNotice] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // Original files kept so a failed upload can be retried without re-picking
  const pendingFilesRef = useRef<Map<string, File>>(new Map())

  function markUploading(id: string, active: boolean) {
    setUploadingIds((prev) => {
      const s = new Set(prev)
      if (active) s.add(id)
      else s.delete(id)
      return s
    })
  }

  function markFailed(id: string, failed: boolean) {
    setFailedIds((prev) => {
      const s = new Set(prev)
      if (failed) s.add(id)
      else s.delete(id)
      return s
    })
  }

  /** Enhance in-canvas and return the result as a JPEG Blob. */
  function renderEnhanced(src: string): Promise<Blob> {
    return new Promise((resolve, reject) => {
      const image = new Image()
      // Blob-hosted images are cross-origin; without this the canvas is tainted
      // and cannot be read back.
      image.crossOrigin = 'anonymous'
      image.onload = () => {
        const canvas = document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        const ctx = canvas.getContext('2d')
        if (!ctx) { reject(new Error('canvas unavailable')); return }
        ctx.filter = 'brightness(1.12) contrast(1.08) saturate(1.22)'
        ctx.drawImage(image, 0, 0)
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('encode failed'))),
          'image/jpeg',
          0.9
        )
      }
      image.onerror = () => reject(new Error('image load failed'))
      image.src = src
    })
  }

  async function enhanceImage(img: StoredImage) {
    setEnhancing((prev) => ({ ...prev, [img.id]: true }))
    setNotice(null)
    try {
      const blob = await renderEnhanced(img.dataUrl)
      // The enhanced copy has to be uploaded too, otherwise it exists only in
      // this browser and the published page keeps showing the original.
      const url = await putBlob(blob, `enhanced-${Date.now()}.jpg`, listingId)
      onImagesChange((images) =>
        images.map((i) => (i.id === img.id ? { ...i, enhancedDataUrl: url } : i))
      )
    } catch {
      setNotice('שיפור התמונה נכשל — נסה שוב בעוד רגע')
    } finally {
      setEnhancing((prev) => ({ ...prev, [img.id]: false }))
    }
  }

  function revertEnhancement(imgId: string) {
    onImagesChange((images) =>
      images.map((i) => (i.id === imgId ? { ...i, enhancedDataUrl: undefined } : i))
    )
  }

  async function runUpload(id: string, file: File) {
    markUploading(id, true)
    try {
      const result = await uploadImage(file, listingId)
      onImagesChange((images) =>
        images.map((img) => (img.id === id && result.url ? { ...img, dataUrl: result.url } : img))
      )
      if (result.uploaded) {
        pendingFilesRef.current.delete(id)
        markFailed(id, false)
      } else {
        pendingFilesRef.current.set(id, file)
        markFailed(id, true)
      }
    } finally {
      markUploading(id, false)
    }
  }

  async function processFiles(files: FileList | File[]) {
    const arr = Array.from(files).filter((f) =>
      ['image/jpeg', 'image/png', 'image/webp'].includes(f.type)
    )
    const remaining = MAX_IMAGES - project.images.length
    const toProcess = arr.slice(0, remaining)
    if (!toProcess.length) return
    setNotice(
      arr.length > toProcess.length
        ? `ניתן להעלות עד ${MAX_IMAGES} תמונות — ${arr.length - toProcess.length} לא נוספו`
        : null
    )

    // Add placeholders with local preview URLs immediately
    const placeholders: StoredImage[] = toProcess.map((file) => ({
      id: `img-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      dataUrl: URL.createObjectURL(file),
      name: file.name,
    }))
    onImagesChange((images) => [...images, ...placeholders])

    // Upload each in parallel, swap placeholder URL for the Blob URL when done
    await Promise.all(
      toProcess.map((file, i) => runUpload(placeholders[i].id, file))
    )
  }

  function retryUpload(id: string) {
    const file = pendingFilesRef.current.get(id)
    if (!file) return
    setNotice(null)
    void runUpload(id, file)
  }

  function moveImage(fromIdx: number, toIdx: number) {
    if (toIdx < 0 || toIdx >= project.images.length) return;
    const updated = [...project.images];
    const [moved] = updated.splice(fromIdx, 1);
    updated.splice(toIdx, 0, moved);
    let heroIdx = project.heroImageIndex;
    if (heroIdx === fromIdx) heroIdx = toIdx;
    else if (fromIdx < heroIdx && toIdx >= heroIdx) heroIdx--;
    else if (fromIdx > heroIdx && toIdx <= heroIdx) heroIdx++;
    onChange({ images: updated, heroImageIndex: heroIdx });
  }

  function removeImage(id: string) {
    const updated = project.images.filter((img) => img.id !== id)
    let heroIdx = project.heroImageIndex
    const removedIdx = project.images.findIndex((img) => img.id === id)
    if (removedIdx === heroIdx) heroIdx = 0
    else if (removedIdx < heroIdx) heroIdx = heroIdx - 1
    pendingFilesRef.current.delete(id)
    markFailed(id, false)
    onChange({ images: updated, heroImageIndex: Math.max(0, heroIdx) })
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault(); setDragOver(false)
    void processFiles(e.dataTransfer.files)
  }

  function handleItemDrop(targetIdx: number) {
    if (draggedIdx === null || draggedIdx === targetIdx) return
    const updated = [...project.images]
    const [moved] = updated.splice(draggedIdx, 1)
    updated.splice(targetIdx, 0, moved)
    let heroIdx = project.heroImageIndex
    if (heroIdx === draggedIdx) heroIdx = targetIdx
    else if (draggedIdx < heroIdx && targetIdx >= heroIdx) heroIdx--
    else if (draggedIdx > heroIdx && targetIdx <= heroIdx) heroIdx++
    onChange({ images: updated, heroImageIndex: heroIdx })
    setDraggedIdx(null)
  }

  const failedCount = project.images.filter((img) => failedIds.has(img.id)).length

  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-bold text-gray-800">תמונות ומדיה</h2>

      {/* Photo tips */}
      <div className="rounded-xl border border-amber-200 bg-amber-50 overflow-hidden">
        <button
          type="button"
          onClick={() => setTipsOpen((p) => !p)}
          className="w-full flex items-center justify-between px-4 py-3 text-sm font-semibold text-amber-800"
        >
          <span>💡 טיפים לצילום נכס מקצועי</span>
          <span className={`transition-transform text-amber-600 ${tipsOpen ? 'rotate-180' : ''}`}>▼</span>
        </button>
        {tipsOpen && (
          <ul className="px-4 pb-4 space-y-2.5">
            {PHOTO_TIPS.map((t, i) => (
              <li key={i} className="flex items-start gap-2.5 text-sm text-amber-900">
                <span className="mt-0.5 shrink-0">{t.icon}</span>
                <span>{t.tip}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Drop zone */}
      {project.images.length >= MAX_IMAGES ? (
        <div className="border-2 border-dashed border-gray-200 rounded-xl p-8 text-center bg-gray-50 opacity-50 cursor-not-allowed select-none">
          <div className="text-4xl mb-2">🖼️</div>
          <p className="text-gray-500 font-medium">הגעת למקסימום — {MAX_IMAGES}/{MAX_IMAGES} תמונות</p>
          <p className="text-sm text-gray-400 mt-1">הסר תמונה כדי להוסיף חדשה</p>
        </div>
      ) : (
        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors ${
            dragOver ? 'border-blue-500 bg-blue-50' : 'border-gray-300 bg-gray-50 hover:border-blue-400 hover:bg-blue-50'
          }`}
        >
          <div className="text-4xl mb-2">🖼️</div>
          <p className="text-gray-600 font-medium">גרור תמונות לכאן או לחץ לבחירה</p>
          <p className="text-sm text-gray-400 mt-1">
            JPG, PNG, WebP | עד {MAX_IMAGES} תמונות
            {project.images.length > 0 && ` (${project.images.length}/${MAX_IMAGES} נבחרו)`}
          </p>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            className="hidden"
            onChange={(e) => { if (e.target.files) void processFiles(e.target.files) }}
          />
        </div>
      )}

      {notice && (
        <p role="status" className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
          {notice}
        </p>
      )}

      {/* Upload failures — these images cannot be published until they upload */}
      {failedCount > 0 && (
        <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3 space-y-1">
          <p className="font-semibold">
            {failedCount === 1 ? 'תמונה אחת לא הועלתה' : `${failedCount} תמונות לא הועלו`}
          </p>
          <p>
            הן מוצגות כאן בתצוגה מקדימה בלבד ולא יופיעו בדף שיפורסם. לחץ על ↻ על כל תמונה מסומנת כדי לנסות שוב.
          </p>
        </div>
      )}

      {/* Image grid */}
      {project.images.length > 0 && (
        <div className="grid grid-cols-3 gap-3">
          {project.images.map((img, idx) => {
            const isUploading = uploadingIds.has(img.id)
            const hasFailed = failedIds.has(img.id)
            return (
              <div
                key={img.id}
                draggable={!isUploading}
                onDragStart={() => setDraggedIdx(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => handleItemDrop(idx)}
                className={`relative group rounded-lg overflow-hidden border-2 cursor-grab active:cursor-grabbing ${
                  hasFailed
                    ? 'border-red-400'
                    : project.heroImageIndex === idx
                    ? 'border-yellow-400'
                    : 'border-transparent'
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={img.enhancedDataUrl ?? img.dataUrl} alt={img.name} className="w-full h-28 object-cover" />

                {/* Enhanced badge */}
                {img.enhancedDataUrl && !isUploading && (
                  <div className="absolute top-1 left-1 bg-purple-500 text-white text-[10px] px-1.5 py-0.5 rounded-full leading-none pointer-events-none">
                    ✨ שופר
                  </div>
                )}

                {isUploading && (
                  <div className="absolute inset-0 bg-white/70 flex items-center justify-center">
                    <svg className="animate-spin h-6 w-6 text-blue-600" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                    </svg>
                  </div>
                )}

                {/* Failed upload — retry */}
                {hasFailed && !isUploading && (
                  <button
                    type="button"
                    onClick={() => retryUpload(img.id)}
                    title="התמונה לא הועלתה — נסה שוב"
                    aria-label={`נסה להעלות שוב את תמונה ${idx + 1}`}
                    className="absolute top-1 left-1 z-10 flex items-center gap-1 bg-red-600 text-white text-[10px] font-semibold px-1.5 py-0.5 rounded-full leading-none"
                  >
                    ↻ לא הועלתה
                  </button>
                )}

                {/* Hero star — always visible when not uploading */}
                {project.heroImageIndex === idx && !isUploading && (
                  <div className="absolute top-1 right-1 bg-yellow-400 rounded-full w-5 h-5 flex items-center justify-center text-xs pointer-events-none">⭐</div>
                )}

                {!isUploading && (
                  <>
                    {/* Desktop: hover overlay (drag-and-drop available) */}
                    <div className="absolute inset-0 bg-black/40 hidden md:flex opacity-0 group-hover:opacity-100 transition-opacity items-center justify-center gap-1.5 flex-wrap p-1">
                      <button
                        type="button"
                        onClick={() => onChange({ heroImageIndex: idx })}
                        title="הגדר כתמונה ראשית"
                        className="bg-yellow-400 text-xs text-white px-2 py-1 rounded"
                      >
                        ⭐ ראשי
                      </button>
                      {!img.enhancedDataUrl ? (
                        <button
                          type="button"
                          onClick={() => void enhanceImage(img)}
                          disabled={enhancing[img.id] || hasFailed}
                          title={hasFailed ? 'יש להעלות את התמונה תחילה' : 'שפר את התמונה'}
                          className="bg-purple-500 text-xs text-white px-2 py-1 rounded disabled:opacity-60"
                        >
                          {enhancing[img.id] ? '...' : '✨ שפר'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => revertEnhancement(img.id)}
                          title="בטל שיפור"
                          className="bg-gray-500 text-xs text-white px-2 py-1 rounded"
                        >
                          ↩ בטל
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => removeImage(img.id)}
                        className="bg-red-500 text-white rounded-full w-6 h-6 flex items-center justify-center text-sm leading-none"
                      >
                        ✕
                      </button>
                    </div>
                    {/* Mobile: always-visible bottom controls */}
                    <div className="absolute bottom-0 inset-x-0 flex md:hidden items-center justify-between px-1 py-1 bg-gradient-to-t from-black/60 to-transparent">
                      <div className="flex gap-0.5">
                        <button
                          type="button"
                          onClick={() => moveImage(idx, idx - 1)}
                          disabled={idx === 0}
                          className="w-6 h-6 rounded bg-white/80 disabled:opacity-30 flex items-center justify-center text-xs text-gray-800 leading-none"
                          aria-label="הזז שמאלה"
                        >‹</button>
                        <button
                          type="button"
                          onClick={() => moveImage(idx, idx + 1)}
                          disabled={idx === project.images.length - 1}
                          className="w-6 h-6 rounded bg-white/80 disabled:opacity-30 flex items-center justify-center text-xs text-gray-800 leading-none"
                          aria-label="הזז ימינה"
                        >›</button>
                      </div>
                      <div className="flex gap-0.5">
                        <button
                          type="button"
                          onClick={() => onChange({ heroImageIndex: idx })}
                          className={`w-6 h-6 rounded flex items-center justify-center text-xs leading-none ${
                            project.heroImageIndex === idx ? 'bg-yellow-400' : 'bg-white/80 text-gray-800'
                          }`}
                          aria-label="הגדר כראשי"
                        >⭐</button>
                        <button
                          type="button"
                          onClick={() => removeImage(img.id)}
                          className="w-6 h-6 rounded bg-red-500/90 text-white flex items-center justify-center text-xs leading-none"
                          aria-label="מחק תמונה"
                        >✕</button>
                      </div>
                    </div>
                  </>
                )}

                {/* Alt text (נגישות) — required by תקן 5568; empty falls back to a generic description */}
                {!isUploading && (
                  <input
                    type="text"
                    value={img.alt ?? ''}
                    onChange={(e) => {
                      const alt = e.target.value
                      onImagesChange((images) =>
                        images.map((i) => (i.id === img.id ? { ...i, alt } : i))
                      )
                    }}
                    onDragStart={(e) => { e.preventDefault(); e.stopPropagation() }}
                    placeholder="תיאור התמונה (נגישות)"
                    aria-label={`תיאור לתמונה ${idx + 1} עבור קוראי מסך`}
                    className="w-full text-[11px] px-1.5 py-1 border-t border-gray-200 bg-white focus:outline-none focus:ring-1 focus:ring-blue-400"
                  />
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Gallery type */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">סוג גלריה</label>
        <div className="space-y-2">
          {GALLERY_OPTIONS.map((opt) => (
            <label key={opt.value} className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="galleryType"
                value={opt.value}
                checked={project.galleryType === opt.value}
                onChange={() => onChange({ galleryType: opt.value })}
                className="text-blue-600"
              />
              <span className="text-gray-700">{opt.label}</span>
            </label>
          ))}
        </div>
      </div>

      {/* Video URL */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">
          קישור לסרטון{' '}
          <span className="text-gray-400 font-normal">(YouTube / Vimeo — אופציונלי)</span>
        </label>
        <input
          type="url"
          value={project.videoUrl}
          onChange={(e) => onChange({ videoUrl: e.target.value })}
          placeholder="https://youtube.com/watch?v=..."
          className="w-full border border-gray-300 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          dir="ltr"
        />
      </div>
    </div>
  )
}
