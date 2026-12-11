'use client';

import { useEffect } from 'react';

// FileDropGuard keeps a file dropped just beside a chat from replacing the
// app: on a page with nowhere to drop it, Chrome opens the file in the tab.
// A drop inside a chat's frame goes to Home's composer, in the frame's own
// document, and never reaches these handlers.
export function FileDropGuard() {
  useEffect(() => {
    const files = (e: DragEvent) => e.dataTransfer?.types.includes('Files');
    const stop = (e: DragEvent) => {
      // A drop zone of the app's own took it first.
      if (!files(e) || e.defaultPrevented) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);
  return null;
}
