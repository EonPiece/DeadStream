import { useState, useRef, useCallback, useEffect } from 'react';
import {
  UploadCloud,
  FileCode,
  Layers,
  Archive,
  X,
  CheckCircle2,
  AlertCircle,
  LoaderCircle,
  FileText,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { DialogShell } from './DialogShell';
import { ConfirmReplaceGameDialog } from './ConfirmReplaceGameDialog';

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

export const isSupportedImportFileName = (name) => {
  if (typeof name !== 'string' || !name.trim()) return false;
  const ext = getFileExtension(name);
  return ['lua', 'manifest', 'zip'].includes(ext) || name.trim().toLowerCase() === 'key.vdf';
};

export const getFileIcon = (ext) => {
  switch (ext) {
    case 'lua':
      return <FileCode size={15} className="text-gray-300 flex-shrink-0" />;
    case 'manifest':
      return <Layers size={15} className="text-gray-300 flex-shrink-0" />;
    case 'zip':
      return <Archive size={15} className="text-gray-300 flex-shrink-0" />;
    default:
      return <FileText size={15} className="text-gray-400 flex-shrink-0" />;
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
  const [pendingConflict, setPendingConflict] = useState(null);
  const fileInputRef = useRef(null);
  const lastDropTimeRef = useRef(0);
  const mountedTimeRef = useRef(0);
  const isImportingRef = useRef(false);
  const pendingConflictRef = useRef(null);
  isImportingRef.current = isImporting;
  pendingConflictRef.current = pendingConflict;

  const resetState = useCallback(() => {
    setSelectedFiles([]);
    setIsDragging(false);
    setIsImporting(false);
    setError('');
    setSuccessReceipt(null);
    setPendingConflict(null);
  }, []);

  useEffect(() => {
    if (open) {
      mountedTimeRef.current = Date.now();
    } else {
      resetState();
    }
  }, [open, resetState]);

  const handleClose = () => {
    if (isImporting) return;
    resetState();
    onClose?.();
  };

  const addFiles = useCallback((newFiles) => {
    setError('');
    setSuccessReceipt(null);
    let duplicateCount = 0;
    setSelectedFiles((current) => {
      const existingNames = new Set(current.map((f) => f.name.toLowerCase()));
      const filtered = [];
      for (const file of newFiles) {
        if (existingNames.has(file.name.toLowerCase())) {
          duplicateCount++;
        } else {
          existingNames.add(file.name.toLowerCase());
          filtered.push(file);
        }
      }
      return [...current, ...filtered];
    });
    if (duplicateCount > 0) {
      setError(
        duplicateCount === 1
          ? '1 duplicate file was already selected.'
          : `${duplicateCount} duplicate files were already selected.`
      );
    }
  }, []);

  const handleNativeBrowse = async () => {
    // Guard against unintended click leakage immediately after modal open or file drop
    if (Date.now() - mountedTimeRef.current < 250) return;
    if (Date.now() - lastDropTimeRef.current < 400) return;

    setError('');
    try {
      if (window.__TAURI_INTERNALS__) {
        const pickedPaths = await invoke('pick_game_import_files');
        if (Array.isArray(pickedPaths)) {
          if (pickedPaths.length > 0) {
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
          }
          // Do not fall through to file input if native picker was invoked
          return;
        }
      }
    } catch (err) {
      console.warn('Native picker failed or unavailable, falling back to file input:', err);
    }
    fileInputRef.current?.click();
  };

  const extractValidHtmlFiles = useCallback(async (fileList) => {
    const validFiles = [];
    let unsupportedName = '';
    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      if (!isSupportedImportFileName(file.name)) {
        unsupportedName = file.name;
        continue;
      }
      try {
        const arrayBuffer = await file.arrayBuffer();
        validFiles.push({
          name: file.name,
          path: file.path || null,
          size: file.size,
          bytes: Array.from(new Uint8Array(arrayBuffer)),
        });
      } catch (readErr) {
        console.error('Failed to read file:', file.name, readErr);
      }
    }
    return { validFiles, unsupportedName };
  }, []);

  const handleDroppedPaths = useCallback((paths) => {
    if (!Array.isArray(paths) || paths.length === 0) return;
    const validFiles = [];
    let unsupportedName = '';
    for (const fullPath of paths) {
      if (typeof fullPath !== 'string' || !fullPath.trim()) continue;
      const name = fullPath.split(/[/\\]/).pop() || '';
      if (!isSupportedImportFileName(name)) {
        unsupportedName = name || fullPath;
        continue;
      }
      validFiles.push({
        name,
        path: fullPath,
        size: null,
        bytes: null,
      });
    }
    if (validFiles.length > 0) {
      addFiles(validFiles);
    }
    if (unsupportedName) {
      setError(`Check your file and try again: '${unsupportedName}' is not a .lua, .manifest, or .zip file.`);
    }
  }, [addFiles]);

  useEffect(() => {
    if (!open || !window.__TAURI_INTERNALS__) return undefined;
    let active = true;
    let unlisten = null;

    getCurrentWindow()
      .onDragDropEvent(({ payload }) => {
        if (!active || !payload || isImportingRef.current || pendingConflictRef.current) return;
        if (payload.type === 'enter' || payload.type === 'over') {
          setIsDragging(true);
        } else if (payload.type === 'leave') {
          setIsDragging(false);
        } else if (payload.type === 'drop') {
          setIsDragging(false);
          lastDropTimeRef.current = Date.now();
          handleDroppedPaths(payload.paths);
        }
      })
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn?.();
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      unlisten?.();
    };
  }, [open, handleDroppedPaths]);

  const handleHtmlFileInput = async (event) => {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;

    const { validFiles, unsupportedName } = await extractValidHtmlFiles(fileList);
    if (validFiles.length > 0) {
      addFiles(validFiles);
    }
    if (unsupportedName) {
      setError(`Check your file and try again: '${unsupportedName}' is not a .lua, .manifest, or .zip file.`);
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
    lastDropTimeRef.current = Date.now();

    const droppedFiles = event.dataTransfer?.files;
    if (!droppedFiles || droppedFiles.length === 0) return;

    const { validFiles, unsupportedName } = await extractValidHtmlFiles(droppedFiles);
    if (validFiles.length > 0) {
      addFiles(validFiles);
    }
    if (unsupportedName) {
      setError(`Check your file and try again: '${unsupportedName}' is not a .lua, .manifest, or .zip file.`);
    }
  };

  const removeFile = (indexToRemove) => {
    setSelectedFiles((current) => current.filter((_, idx) => idx !== indexToRemove));
    setError('');
  };

  const executeImport = async () => {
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

  const handleImport = async () => {
    if (selectedFiles.length === 0 || isImporting) return;
    setError('');

    try {
      if (window.__TAURI_INTERNALS__) {
        const payload = selectedFiles.map((f) => ({
          name: f.name,
          path: f.path || null,
          bytes: f.bytes || null,
        }));

        // Check if game or files already exist
        const conflict = await invoke('check_game_import_conflicts', {
          inputs: payload,
          steamFolder: steamFolder || null,
        });

        if (conflict && conflict.hasConflict) {
          setPendingConflict(conflict);
          return;
        }
      }
    } catch (err) {
      console.warn('Conflict check fell back to direct import:', err);
    }

    await executeImport();
  };

  return (
    <>
      <DialogShell
      open={open}
      onDismiss={handleClose}
      labelledBy="import-game-dialog-title"
      describedBy="import-game-dialog-desc"
      className="w-full max-w-lg rounded-lg border border-white/[0.08] bg-[#2F3030] px-5 pt-5 pb-3 shadow-2xl shadow-black/70 sm:px-6 sm:pt-5.5 sm:pb-3"
    >
      {/* Clean Minimal Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2
            id="import-game-dialog-title"
            className="text-base font-semibold leading-snug tracking-tight text-white"
          >
            Add Game to Library
          </h2>
          <p id="import-game-dialog-desc" className="mt-0.5 text-xs leading-relaxed text-gray-300">
            Upload game scripts or manifests to add the title directly to Steam.
          </p>
        </div>
        <button
          type="button"
          onClick={handleClose}
          disabled={isImporting}
          aria-label="Close dialog"
          className="flex h-7 w-7 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
        >
          <X size={15} />
        </button>
      </div>

      <div className="mt-3.5 space-y-3">
        {/* Error Alert */}
        {error && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-md border border-red-500/20 bg-red-500/10 p-2.5 text-xs text-red-200 animate-in fade-in duration-150"
          >
            <AlertCircle size={14} className="mt-0.5 flex-shrink-0 text-red-400" />
            <div className="flex-1 min-w-0">
              <p className="leading-relaxed text-red-200">{error}</p>
            </div>
            <button
              type="button"
              onClick={() => setError('')}
              className="text-red-300/70 hover:text-red-100 flex-shrink-0 ml-1"
              aria-label="Dismiss error"
            >
              <X size={12} />
            </button>
          </div>
        )}

        {/* Success Feedback */}
        {successReceipt ? (
          <div
            role="status"
            className="rounded-md border border-white/10 bg-black/20 p-3.5 text-xs text-gray-200 animate-in fade-in duration-150"
          >
            <div className="flex items-center gap-2.5">
              <CheckCircle2 size={15} className="text-white flex-shrink-0" />
              <span className="text-[13px] font-medium text-white">
                {successReceipt.message || 'Game files successfully applied to your Steam library!'}
              </span>
            </div>

            {Array.isArray(successReceipt.details) && successReceipt.details.length > 0 && (
              <div className="mt-2.5 flex max-h-36 flex-wrap gap-1.5 overflow-y-auto pr-1 pt-2">
                {successReceipt.details.map((detail, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center rounded bg-white/[0.06] border border-white/5 px-2 py-0.5 text-[11px] text-gray-300 font-mono"
                  >
                    {detail}
                  </span>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Clean Dropzone */}
            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={`group flex flex-col items-center justify-center rounded-md border border-dashed py-9 sm:py-10 px-4 text-center transition-colors ${
                isDragging
                  ? 'border-white/40 bg-white/[0.06]'
                  : 'border-white/15 bg-black/20 hover:border-white/25'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".lua,.manifest,.zip,.vdf"
                onChange={handleHtmlFileInput}
                className="hidden"
              />

              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  handleNativeBrowse();
                }}
                className="flex items-center justify-center text-gray-400 transition-transform hover:scale-110 hover:text-white focus:outline-none cursor-pointer"
                aria-label="Browse files"
                title="Browse files"
              >
                <UploadCloud
                  size={26}
                  className="transition-colors"
                />
              </button>

              <p className="mt-2.5 text-xs font-medium text-gray-200">
                Drop files here, or{' '}
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleNativeBrowse();
                  }}
                  className="underline underline-offset-2 text-white hover:text-gray-300 transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-white/50 rounded-sm cursor-pointer font-medium"
                >
                  browse files
                </button>
              </p>
              <p className="mt-1 text-[11px] text-gray-400">
                Supports <span className="text-gray-300">.lua</span>,{' '}
                <span className="text-gray-300">.manifest</span>, and{' '}
                <span className="text-gray-300">.zip</span> packages
              </p>
            </div>

            {/* Selected Files List */}
            {selectedFiles.length > 0 && (
              <div className="space-y-1.5 pt-0.5">
                <div className="flex items-center justify-between text-[11px] text-gray-400 px-0.5">
                  <span>Selected files ({selectedFiles.length})</span>
                  <button
                    type="button"
                    onClick={() => setSelectedFiles([])}
                    className="text-gray-400 hover:text-white transition-colors"
                  >
                    Clear all
                  </button>
                </div>

                <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                  {selectedFiles.map((file, idx) => {
                    const ext = getFileExtension(file.name);
                    return (
                      <div
                        key={idx}
                        className="flex items-center justify-between gap-2.5 rounded-md border border-white/[0.04] bg-black/25 px-2.5 py-1.5 text-xs text-gray-200"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {getFileIcon(ext)}
                          <span className="truncate font-mono text-[12px]">{file.name}</span>
                          {file.size ? (
                            <span className="text-[10px] text-gray-400 flex-shrink-0">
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
                          className="flex h-5 w-5 flex-shrink-0 items-center justify-center text-gray-400 hover:text-white transition-colors"
                          aria-label={`Remove ${file.name}`}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Footer Actions - Clean minimal without separator line */}
      <div className="mt-3.5 flex items-center justify-end gap-2.5">
        {successReceipt ? (
          <>
            <button
              type="button"
              onClick={handleClose}
              className="h-8 rounded-md px-3 text-[13px] font-medium text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white"
            >
              Close
            </button>
            <button
              type="button"
              onClick={resetState}
              className="h-8 rounded-md bg-white px-3.5 text-[13px] font-medium text-[#202020] transition-colors hover:bg-gray-200"
            >
              Add Another
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={handleClose}
              disabled={isImporting}
              className="h-8 rounded-md px-3 text-[13px] font-medium text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleImport}
              disabled={selectedFiles.length === 0 || isImporting}
              className="flex h-8 items-center gap-1.5 rounded-md bg-white px-3.5 text-[13px] font-medium text-[#202020] transition-colors hover:bg-gray-200 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {isImporting ? (
                <>
                  <LoaderCircle size={14} className="animate-spin text-[#202020]" />
                  <span>Applying...</span>
                </>
              ) : (
                <span>Add to Library{selectedFiles.length > 0 ? ` (${selectedFiles.length})` : ''}</span>
              )}
            </button>
          </>
        )}
      </div>
    </DialogShell>

    <ConfirmReplaceGameDialog
      open={Boolean(pendingConflict)}
      conflict={pendingConflict}
      isReplacing={isImporting}
      onCancel={() => setPendingConflict(null)}
      onConfirm={async () => {
        setPendingConflict(null);
        await executeImport();
      }}
    />
    </>
  );
};
