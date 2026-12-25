const MAX_SIDE = 600
const JPEG_QUALITY = 0.8

/** The picture as a file to send. The site may not `fetch` a data: address. */
export function coverFile(dataUrl: string): File {
  const [head = '', data = ''] = dataUrl.split(',')
  const type = head.slice('data:'.length).split(';')[0]
  return new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], 'cover', { type })
}

/** A picture of any size as a small JPEG: covers share localStorage with the whole library. */
export async function smallCover(picture: Blob): Promise<string> {
  const url = URL.createObjectURL(picture)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas unavailable')
    // JPEG has no transparency: without this a see-through logo lands on black
    context.fillStyle = 'white'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', JPEG_QUALITY)
  } finally {
    URL.revokeObjectURL(url)
  }
}
