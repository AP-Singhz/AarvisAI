import { useState } from 'react'

export function usePagination<T>(items: readonly T[], size: number) {
  const [requested, setPage] = useState(0)
  const pages = Math.max(1, Math.ceil(items.length / size))
  const page = Math.min(requested, pages - 1)
  return { items: items.slice(page * size, (page + 1) * size), page, pages, setPage }
}

export function Pagination({ page, pages, setPage, label = 'Pages' }: {
  page: number; pages: number; setPage: (page: number) => void; label?: string
}) {
  if (pages <= 1) return null
  return (
    <nav className="pagination" aria-label={label}>
      <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
      <span aria-live="polite">{page + 1} / {pages}</span>
      <button type="button" disabled={page === pages - 1} onClick={() => setPage(page + 1)}>Next</button>
    </nav>
  )
}

export function PagedText({ text, size = 300 }: { text: string; size?: number }) {
  const parts: string[] = []
  for (let index = 0; index < text.length; index += size) parts.push(text.slice(index, index + size))
  const pagination = usePagination(parts, 1)
  return <div className="paged-text"><p>{pagination.items[0]}</p><Pagination {...pagination} label="Response pages" /></div>
}
