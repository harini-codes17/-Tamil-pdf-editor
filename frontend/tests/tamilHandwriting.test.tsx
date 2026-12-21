import '@testing-library/jest-dom/vitest';
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TamilHandwritingKeyboard } from '../src/features/tamil/handwriting/TamilHandwritingKeyboard';
import { TAMIL_PROTOTYPES } from '../src/features/tamil/handwriting/tamilPrototypes';

if (typeof window !== 'undefined' && typeof window.PointerEvent === 'undefined') {
  class MockPointerEvent extends MouseEvent {
    pointerId: number;
    constructor(type: string, params: PointerEventInit = {}) {
      super(type, params);
      this.pointerId = params.pointerId ?? 1;
    }
  }
  (window as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent =
    MockPointerEvent as unknown as typeof PointerEvent;
}

function HandwritingHarness({ initialFont = 'Nirmala UI • 14pt' }: { initialFont?: string }) {
  const [docText, setDocText] = useState('');
  return (
    <div>
      <div data-testid="doc-output">{docText}</div>
      <TamilHandwritingKeyboard
        activeFontLabel={initialFont}
        activeColor="#0D1B3E"
        onInsert={(txt) => setDocText((prev) => prev + txt)}
        onSpace={() => setDocText((prev) => prev + ' ')}
        onBackspace={() => setDocText((prev) => prev.slice(0, -1))}
      />
    </div>
  );
}

describe('TamilHandwritingKeyboard (Mouse-Written & On-Screen Tamil Keyboard)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('displays the exact active document font and inserts mouse-drawn Tamil strokes', () => {
    render(<HandwritingHarness initialFont="Latha • 14pt" />);

    expect(screen.getByTestId('tamil-hw-active-font')).toHaveTextContent('Font: Latha • 14pt');

    const canvas = screen.getByTestId('tamil-handwriting-canvas') as HTMLCanvasElement;
    // Use the first prototype's first stroke variant scaled onto the 320x190 canvas
    const proto = TAMIL_PROTOTYPES[0];
    expect(proto).toBeTruthy();

    for (const stroke of proto.variants[0]) {
      const first = stroke[0];
      fireEvent.pointerDown(canvas, {
        pointerId: 1,
        clientX: first[0] * 200 + 40,
        clientY: first[1] * 120 + 25,
      });
      for (const pt of stroke.slice(1)) {
        fireEvent.pointerMove(canvas, {
          pointerId: 1,
          clientX: pt[0] * 200 + 40,
          clientY: pt[1] * 120 + 25,
        });
      }
      const last = stroke[stroke.length - 1];
      fireEvent.pointerUp(canvas, {
        pointerId: 1,
        clientX: last[0] * 200 + 40,
        clientY: last[1] * 120 + 25,
      });
    }

    const candidatesEl = screen.getByTestId('tamil-hw-candidates');
    const buttons = candidatesEl.querySelectorAll('button[data-candidate]');
    expect(buttons.length).toBeGreaterThan(0);

    // Click Insert button -> inserts top recognized Tamil character into the document
    fireEvent.click(screen.getByTestId('tamil-hw-insert-btn'));
    const docOut = screen.getByTestId('doc-output').textContent ?? '';
    expect(docOut.length).toBeGreaterThan(0);
    expect(/[\u0B80-\u0BFF]/.test(docOut)).toBe(true);
  });

  it('supports switching to the clickable on-screen Tamil keyboard and composing Tamil words', () => {
    render(<HandwritingHarness initialFont="Nirmala UI • 12pt" />);

    fireEvent.click(screen.getByTestId('tamil-mode-keyboard'));
    const kb = screen.getByTestId('tamil-onscreen-keyboard');
    expect(kb).toBeInTheDocument();

    // Compose "வணக்கம்" using clickable Tamil keys + pulli modifier
    for (const ch of ['வ', 'ண', 'க', '்', 'க', 'ம', '்']) {
      fireEvent.click(screen.getByRole('button', { name: ch }));
    }

    expect(screen.getByTestId('doc-output')).toHaveTextContent('வணக்கம்');
  });
});
