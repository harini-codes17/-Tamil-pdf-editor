import React, { useState } from 'react';
import {
  Layers, Scissors, SplitSquareHorizontal, LayoutGrid, ImagePlus, Minimize2,
  FileCheck2, FileText, Table2, Images, FolderDown, Archive, ShieldAlert,
  Lock, Unlock, Droplets, Hash, FileCog, SearchCheck, GitCompare, ScanText,
  Languages, FileSpreadsheet,
} from 'lucide-react';
import type { ToolId } from '../../types';
import { TOOL_CATALOG, TOOL_CATEGORIES } from '../../lib/toolCatalog';

export const TOOL_ICONS: Record<ToolId, React.ReactNode> = {
  tamil_pdf_to_word: <FileSpreadsheet size={20} />,
  tamil_validate: <Languages size={20} />,
  merge: <Layers size={20} />,
  split: <Scissors size={20} />,
  split_middle: <SplitSquareHorizontal size={20} />,
  organize: <LayoutGrid size={20} />,
  create_images: <ImagePlus size={20} />,
  to_docx: <FileText size={20} />,
  to_xlsx: <Table2 size={20} />,
  to_images: <Images size={20} />,
  extract_images: <FolderDown size={20} />,
  to_pdfa: <Archive size={20} />,
  compress: <Minimize2 size={20} />,
  flatten: <FileCheck2 size={20} />,
  redact: <ShieldAlert size={20} />,
  protect: <Lock size={20} />,
  unlock: <Unlock size={20} />,
  watermark: <Droplets size={20} />,
  header_footer: <Hash size={20} />,
  metadata: <FileCog size={20} />,
  find_replace: <SearchCheck size={20} />,
  compare: <GitCompare size={20} />,
  ocr: <ScanText size={20} />,
};

export const ToolsHub: React.FC<{
  search: string;
  onSelectTool: (id: ToolId) => void;
}> = ({ search, onSelectTool }) => {
  const [category, setCategory] = useState<string>('all');
  const q = search.trim().toLowerCase();
  const filtered = TOOL_CATALOG.filter((t) => {
    if (category !== 'all' && t.category !== category) return false;
    if (!q) return true;
    return t.title.toLowerCase().includes(q) || t.desc.toLowerCase().includes(q);
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        {TOOL_CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setCategory(c.id)}
            className="px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors"
            style={{
              background: category === c.id ? 'var(--accent)' : 'var(--surface)',
              color: category === c.id ? 'var(--accent-fg)' : 'var(--text-muted)',
              borderColor: category === c.id ? 'var(--accent)' : 'var(--border)',
            }}
          >
            {c.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {filtered.map((tool) => (
          <button
            key={tool.id}
            type="button"
            onClick={() => onSelectTool(tool.id)}
            className="group text-start rounded-2xl border p-4 transition-all hover:-translate-y-0.5 flex flex-col gap-3"
            style={{
              background: 'var(--surface)',
              borderColor: 'var(--border)',
              boxShadow: 'var(--shadow-sm)',
            }}
          >
            <div className="flex items-start justify-between w-full">
              <div
                className="p-2.5 rounded-xl transition-colors"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                {TOOL_ICONS[tool.id]}
              </div>
              {tool.badge && (
                <span
                  className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full"
                  style={{ background: 'var(--surface-alt)', color: 'var(--text-muted)' }}
                >
                  {tool.badge}
                </span>
              )}
            </div>
            <div>
              <h3 className="font-semibold text-sm mb-1" style={{ color: 'var(--text)' }}>
                {tool.title}
              </h3>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                {tool.desc}
              </p>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
};
