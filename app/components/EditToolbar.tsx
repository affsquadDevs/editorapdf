'use client';

import { ArrowUpRight, Circle, Highlighter, Image, Minus, MousePointer2, Signature, Square, Type } from 'lucide-react';
import { useAppTranslations } from '../i18n/TranslationProvider';
import { usePdfStore } from '../store/pdfStore';

const tools = [
  { mode: 'none', icon: MousePointer2, label: 'select', title: 'selectTitle' },
  { mode: 'text', icon: Type, label: 'text', title: 'textTitle' },
  { mode: 'image', icon: Image, label: 'image', title: 'imageTitle' },
  { mode: 'shape', icon: Square, label: 'shape', title: 'shapeTitle' },
  { mode: 'signature', icon: Signature, label: 'signature', title: 'signatureTitle' },
] as const;

const shapes = [
  { type: 'rectangle', icon: Square, label: 'rectangle' },
  { type: 'circle', icon: Circle, label: 'circle' },
  { type: 'line', icon: Minus, label: 'line' },
  { type: 'arrow', icon: ArrowUpRight, label: 'arrow' },
  { type: 'highlight', icon: Highlighter, label: 'highlight' },
] as const;

const toolButton = 'flex min-h-11 flex-col items-center justify-center gap-0.5 self-stretch rounded-lg border px-1 text-[11px] font-medium transition-colors sm:min-h-10 sm:flex-row sm:gap-1.5 sm:px-2.5 sm:text-xs';
const shapeButton = 'flex min-h-9 min-w-9 items-center justify-center gap-1 rounded-md border px-1.5 text-xs font-medium transition-colors';
const activeButton = 'border-primary-500/30 bg-primary-500/15 text-primary-200';
const idleButton = 'border-transparent text-surface-300 hover:bg-surface-800 hover:text-white';

export default function EditToolbar() {
  const { t } = useAppTranslations();
  const label = (key: string) => t(`editor.editToolbar.${key}`);
  const editMode = usePdfStore((state) => state.editMode);
  const setEditMode = usePdfStore((state) => state.setEditMode);
  const shapeType = usePdfStore((state) => state.selectedShapeType);
  const selectShape = usePdfStore((state) => state.setSelectedShapeType);
  const shapeStyle = usePdfStore((state) => state.selectedShapeStyle);
  const selectShapeStyle = usePdfStore((state) => state.setSelectedShapeStyle);

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-surface-700/70 bg-surface-900/90 px-2.5 py-1.5 lg:px-5">
      <div role="group" aria-label={label('tools')} className="grid w-full grid-cols-5 gap-0.5 sm:flex sm:w-auto sm:gap-1">
        {tools.map(({ mode, icon: Icon, label: name, title }) => (
          <button
            key={mode}
            type="button"
            onClick={() => setEditMode(mode === 'signature' && editMode === mode ? 'none' : mode)}
            aria-pressed={editMode === mode}
            aria-label={label(name)}
            title={label(title)}
            className={`${toolButton} ${editMode === mode ? activeButton : idleButton}`}
          >
            <Icon size={16} className="shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">{label(name)}</span>
          </button>
        ))}
      </div>

      {editMode === 'shape' && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 sm:border-l sm:border-surface-700/70 sm:pl-3">
          <div role="group" aria-label={label('shape')} className="flex items-center gap-0.5">
            {shapes.map(({ type, icon: Icon, label: name }) => (
              <button
                key={type}
                type="button"
                onClick={() => selectShape(type)}
                aria-pressed={shapeType === type}
                aria-label={label(name)}
                title={label(name)}
                className={`${shapeButton} ${shapeType === type ? activeButton : idleButton}`}
              >
                <Icon size={16} aria-hidden="true" />
              </button>
            ))}
          </div>

          {(shapeType === 'rectangle' || shapeType === 'circle') && (
            <div className="flex items-center gap-0.5 border-l border-surface-700/70 pl-2">
              {(['outline', 'filled'] as const).map((style) => (
                <button
                  key={style}
                  type="button"
                  onClick={() => selectShapeStyle(style)}
                  aria-pressed={shapeStyle === style}
                  title={label(`${style}Title`)}
                  className={`${shapeButton} ${shapeStyle === style ? activeButton : idleButton}`}
                >
                  {label(style)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <p className="text-[11px] leading-4 text-surface-400 sm:ml-auto sm:text-xs" aria-live="polite">
        {editMode === 'none' ? '' : label(`instruction.${editMode}`)}
      </p>
    </div>
  );
}
