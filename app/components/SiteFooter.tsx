'use client'

import { usePathname } from 'next/navigation'
import type { ReactNode } from 'react'
import { isEditorPathname } from '../lib/editorRoute'

export default function SiteFooter({ children }: { children: ReactNode }) {
  const pathname = usePathname()

  return isEditorPathname(pathname) ? null : children
}
