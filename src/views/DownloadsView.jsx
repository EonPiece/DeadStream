import { useRef } from 'react';
import { Download } from 'lucide-react';
import { useOverlayScrollbar, OverlayScrollbar } from '../hooks/useOverlayScrollbar';
import { typeClass } from '../components/ui/Button';

export const DownloadsView = ({ sidebarInset = false }) => {
  const pageScrollRef = useRef(null);
  const overlayScrollbar = useOverlayScrollbar(pageScrollRef);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#161616]">
      <div ref={pageScrollRef} style={sidebarInset ? { paddingLeft: 'calc(var(--sidebar-width) + 1.5rem)' } : undefined} className="h-full overflow-y-auto overscroll-y-none px-4 pb-10 pt-14 sm:px-6 sm:pb-12 sm:pt-16 lg:px-12">
        <div className="mx-auto max-w-[1400px]">
          <div className="border-b border-white/10 pb-6">
            <p className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-gray-400">Library</p>
            <h1 className={`${typeClass('display')} text-white`}>Downloads</h1>
            <p className="mt-2 text-sm text-gray-400">View game installation activity.</p>
          </div>
          <section className="mt-8 flex min-h-[320px] flex-col items-center justify-center rounded-md border border-white/[0.07] bg-white/[0.02] px-6 text-center">
            <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-white/[0.06] text-gray-300">
              <Download size={25} strokeWidth={1.7} />
            </div>
            <h2 className={`${typeClass('title')} text-white`}>No active downloads</h2>
            <p className="mt-2 max-w-sm text-sm leading-relaxed text-gray-400">Download activity will appear here when game installs are connected.</p>
          </section>
        </div>
      </div>
      <OverlayScrollbar trackRef={overlayScrollbar.trackRef} thumbRef={overlayScrollbar.thumbRef} onThumbPointerDown={overlayScrollbar.onThumbPointerDown} />
    </div>
  );
};
