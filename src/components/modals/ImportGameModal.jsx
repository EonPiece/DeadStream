import { useState, useRef, useCallback } from 'react';
import {
  UploadCloud,
  FileCode,
  Layers,
  Archive,
  X,
  CheckCircle2,
  AlertCircle,
  LoaderCircle,
  Plus,
  FileText,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { DialogShell } from './DialogShell';

export const formatFileSize = (bytes) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(value < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
};

export const getFileExtension = (name) => {
  if (typeof name !== 'string') return '';
  const parts = name.split('.');
  return parts.length > 1 ? parts.pop().toLowerCase() : '';
};

export const getFileIcon = (ext) => {
  switch (ext) {
    case 'lua':
      return <FileCode size={18} className="text-cyan-400" />;
    case 'manifest':
      return <Layers size={18} className="text-blue-400" />;
    case 'zip':
      return <Archive size={18} className="text-amber-400" />;
    default:
      return <FileText size={18} className="text-gray-400" />;
  }
};

export const ImportGameModal = ({
  open,
  onClose,
  onGameImported,
  steamFolder = null,
}) => {
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [error, setError] = useState('');
  const [successReceipt, setSuccessReceipt] = useState(null);
  const fileInputRef = useRef(null);

  const resetState = useCallback(() => {
    setSelectedFiles([]);
    setIsDragging(false);
    setIsImporting(false);
    setError('');
    setSuccessReceipt(null);
  }, []);

  const handleClose = () => {
    if (isImporting) return;
    resetState();
    onClose?.();
  };

  const addFiles = useCallback((newFiles) => {
    setError('');
    setSuccessReceipt(null);
    setSelectedFiles((current) => {
      const existingNames = new Set(current.map((f) => f.name));
      const filtered = newFiles.filter((f) => !existingNames.has(f.name));
      return [...current, ...filtered];
    });
  }, []);

  const handleNativeBrowse = async () => {
    setError('');
    try {
      if (window.__TAURI_INTERNALS__) {
        const pickedPaths = await invoke('pick_game_import_files');
        if (Array.isArray(pickedPaths) && pickedPaths.length > 0) {
          const files = pickedPaths.map((fullPath) => {
            const name = fullPath.split(/[/\\]/).pop();
            return {
              name,
              path: fullPath,
              size: null,
              bytes: null,
            };
          });
          addFiles(files);
          return;
        }
      }
    } catch (err) {
      console.warn('Native picker failed or unavailable, falling back to file input:', err);
    }
    fileInputRef.current?.click();
  };

  const handleHtmlFileInput = async (event) => {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;

    const files = [];
    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      const ext = getFileExtension(file.name);
      if (!['lua', 'manifest', 'zip'].includes(ext) && file.name.toLowerCase() !== 'key.vdf') {
        setError(`Check your file and try again: '${file.name}' is not a .lua, .manifest, or .zip file.`);
        continue;
      }

      try {
        const arrayBuffer = await file.arrayBuffer();
        files.push({
          name: file.name,
          path: file.path || null,
          size: file.size,
          bytes: Array.from(new Uint8Array(arrayBuffer)),
        });
      } catch (readErr) {
        console.error('Failed to read file:', file.name, readErr);
      }
    }

    if (files.length > 0) {
      addFiles(files);
    }
    event.target.value = '';
  };

  const handleDragOver = (event) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (event) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = async (event) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);

    const droppedFiles = event.dataTransfer.files;
    if (!droppedFiles || droppedFiles.length === 0) return;

    const files = [];
    for (let i = 0; i < droppedFiles.length; i++) {
      const file = droppedFiles[i];
      const ext = getFileExtension(file.name);
      if (!['lua', 'manifest', 'zip'].includes(ext) && file.name.toLowerCase() !== 'key.vdf') {
        setError(`Check your file and try again: '${file.name}' is not a .lua, .manifest, or .zip file.`);
        continue;
      }

      try {
        const arrayBuffer = await file.arrayBuffer();
        files.push({
          name: file.name,
          path: file.path || null,
          size: file.size,
          bytes: Array.from(new Uint8Array(arrayBuffer)),
        });
      } catch (readErr) {
        console.error('Failed to read dropped file:', file.name, readErr);
      }
    }

    if (files.length > 0) {
      addFiles(files);
    }
  };

  const removeFile = (indexToRemove) => {
    setSelectedFiles((current) => current.filter((_, idx) => idx !== indexToRemove));
    setError('');
  };

  const handleImport = async () => {
    if (selectedFiles.length === 0 || isImporting) return;

    setIsImporting(true);
    setError('');
    setSuccessReceipt(null);

    try {
      if (!window.__TAURI_INTERNALS__) {
        throw new Error('Game importing is only available in the DeadStream desktop application.');
      }

      const payload = selectedFiles.map((f) => ({
        name: f.name,
        path: f.path || null,
        bytes: f.bytes || null,
      }));

      const receipt = await invoke('import_game_files', {
        inputs: payload,
        steamFolder: steamFolder || null,
      });

      if (receipt && receipt.success) {
        setSuccessReceipt(receipt);
        onGameImported?.({
          appId: receipt.appId,
          name: receipt.gameTitle || null,
          receipt,
        });
      } else {
        setError(receipt?.message || 'Check your file and try again: Could not apply game files.');
      }
    } catch (err) {
      console.error('Import failed:', err);
      const msg = typeof err === 'string' ? err : err?.message || 'Check your file and try again.';
      setError(msg);
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <DialogShell
      open={open}
      onDismiss={handleClose}
      labelledBy="import-game-dialog-title"
      describedBy="import-game-dialog-desc"
      className="w-full max-w-xl rounded-xl border border-white/10 bg-[#141416]/95 p-6 shadow-2xl shadow-black/80 backdrop-blur-xl sm:p-7"
    >
      <div className="flex items-center justify-between border-b border-white/10 pb-4">
        <div>
          <h2
            id="import-game-dialog-title"
            className="text-lg font-semibold tracking-tight text-white flex items-center gap-2"
          >
            <Plus size={18} className="text-cyan-400" />
            Add Game to Library
          </h2>
          <p id="import-game-dialog-desc" className="mt-1 text-xs text-gray-400">
            Upload <span className="text-cyan-300 font-medium">.lua</span>,{' '}
            <span className="text-blue-300 font-medium">.manifest</span>, or{' '}
            <span className="text-amber-300 font-medium">.zip</span> to add games directly to Steam.
          </p>
        </div>
        <button
          type="button"
          onClick={handleClose}
          disabled={isImporting}
          aria-label="Close dialog"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-gray-400 transition-colors hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
        >
          <X size={18} />
        </button>
      </div>

      <div className="mt-5 space-y-4">
        {/* Error Feedback */}
        {error && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-lg border border-red-500/20 bg-red-500/10 p-3.5 text-xs text-red-200 animate-in fade-in duration-150"
          >
            <AlertCircle size={18} className="flex-shrink-0 text-red-400 mt-0.5" />
            <div className="flex-1 min-w-0">
              <span className="font-semibold block text-red-300">File Error</span>
              <span className="break-words mt-0.5 block leading-relaxed">{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setError('')}
              className="text-red-300/70 hover:text-red-100 flex-shrink-0"
              aria-label="Dismiss error"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Success Feedback */}
        {successReceipt && (
          <div
            role="status"
            className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-emerald-200 animate-in fade-in duration-200"
          >
            <div className="flex items-center gap-2.5">
              <CheckCircle2 size={20} className="text-emerald-400 flex-shrink-0" />
              <span className="text-sm font-semibold text-emerald-100">
                {successReceipt.message || 'Successful: Game files applied to your Steam library!'}
              </span>
            </div>

            {Array.isArray(successReceipt.details) && successReceipt.details.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5 pt-2 border-t border-emerald-500/20">
                {successReceipt.details.map((detail, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center rounded-md bg-emerald-950/60 px-2 py-1 text-[11px] text-emerald-300 font-mono"
                  >
                    {detail}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Upload Dropzone */}
        {!successReceipt && (
          <div>
            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onClick={handleNativeBrowse}
              className={`group relative flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center transition-all ${
                isDragging
                  ? 'border-cyan-400 bg-cyan-500/10 shadow-lg shadow-cyan-500/10'
                  : 'border-white/15 bg-white/[0.03] hover:border-cyan-400/40 hover:bg-white/[0.05]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".lua,.manifest,.zip"
                onChange={handleHtmlFileInput}
                className="hidden"
              />

              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-cyan-500/10 text-cyan-400 group-hover:scale-105 group-hover:bg-cyan-500/20 transition-transform">
                <UploadCloud size={24} />
              </div>

              <p className="mt-3 text-sm font-medium text-gray-200">
                Drag and drop your files here, or <span className="text-cyan-400 underline underline-offset-2">browse</span>
              </p>
              <p className="mt-1 text-xs text-gray-400">
                Supports <span className="text-gray-300">.lua</span> (App scripts),{' '}
                <span className="text-gray-300">.manifest</span> (Depots), and{' '}
                <span className="text-gray-300">.zip</span> packages
              </p>
            </div>

            {/* Selected Files List */}
            {selectedFiles.length > 0 && (
              <div className="mt-4 space-y-2">
                <div className="flex items-center justify-between text-xs text-gray-400 px-1">
                  <span>Selected files ({selectedFiles.length})</span>
                  <button
                    type="button"
                    onClick={() => setSelectedFiles([])}
                    className="text-gray-400 hover:text-white transition-colors"
                  >
                    Clear all
                  </button>
                </div>

                <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                  {selectedFiles.map((file, idx) => {
                    const ext = getFileExtension(file.name);
                    return (
                      <div
                        key={idx}
                        className="flex items-center justify-between gap-3 rounded-lg border border-white/5 bg-white/[0.04] px-3 py-2 text-xs text-gray-200"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {getFileIcon(ext)}
                          <span className="truncate font-medium">{file.name}</span>
                          {file.size ? (
                            <span className="text-[11px] text-gray-400 flex-shrink-0">
                              ({formatFileSize(file.size)})
                            </span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeFile(idx);
                          }}
                          disabled={isImporting}
                          className="flex h-5 w-5 items-center justify-center text-gray-400 hover:text-white"
                          aria-label={`Remove ${file.name}`}
                        >
                          <X size={14} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer Actions */}
      <div className="mt-6 flex items-center justify-end gap-3 border-t border-white/10 pt-4">
        {successReceipt ? (
          <>
            <button
              type="button"
              onClick={resetState}
              className="h-9 rounded-lg border border-white/10 bg-white/[0.05] px-4 text-xs font-semibold text-gray-200 hover:bg-white/[0.1] hover:text-white transition-colors"
            >
              Add Another Game
            </button>
            <button
              type="button"
              onClick={handleClose}
              className="h-9 rounded-lg bg-cyan-500 px-4 text-xs font-semibold text-black hover:bg-cyan-400 transition-colors shadow-lg shadow-cyan-500/20"
            >
              View in Library
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={handleClose}
              disabled={isImporting}
              className="h-9 rounded-lg px-4 text-xs font-semibold text-gray-300 hover:bg-white/[0.06] hover:text-white transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleImport}
              disabled={selectedFiles.length === 0 || isImporting}
              className="flex h-9 items-center gap-2 rounded-lg bg-cyan-500 px-4 text-xs font-semibold text-black hover:bg-cyan-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-lg shadow-cyan-500/20"
            >
              {isImporting ? (
                <>
                  <LoaderCircle size={15} className="animate-spin" />
                  <span>Applying Files...</span>
                </>
              ) : (
                <>
                  <Plus size={15} />
                  <span>Add to Library ({selectedFiles.length})</span>
                </>
              )}
            </button>
          </>
        )}
      </div>
    </DialogShell>
  );
};
