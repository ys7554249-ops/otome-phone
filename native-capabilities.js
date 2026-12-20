(function () {
  'use strict';

  if (!window.Capacitor || !window.Capacitor.isNativePlatform || !window.Capacitor.isNativePlatform()) return;

  const Filesystem = window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
  const Share = window.Capacitor.Plugins && window.Capacitor.Plugins.Share;
  if (!Filesystem || !Share) return;

  async function blobToBase64(blob) {
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
      reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
      reader.readAsDataURL(blob);
    });
  }

  function dataUrlToFile(dataUrl, filename) {
    const match = /^data:([^;,]+)?(?:;base64)?,(.*)$/.exec(dataUrl || '');
    if (!match) throw new Error('文件格式无效');
    const mime = match[1] || 'application/octet-stream';
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new File([bytes], filename, { type: mime });
  }

  window.otomeNativeShareFile = async function (blob, filename, title) {
    const digest = await blobToBase64(blob);
    const saved = await Filesystem.writeFile({
      path: filename,
      data: digest,
      directory: 'CACHE'
    });
    await Share.share({ title: title || filename, url: saved.uri, dialogTitle: title || filename });
  };

  window.otomeNativePickFile = function (accept) {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept || 'application/json,.json';
      input.style.display = 'none';
      input.onchange = () => {
        const file = input.files && input.files[0];
        input.remove();
        if (!file) return reject(new Error('未选择文件'));
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
        reader.onload = () => resolve(dataUrlToFile(String(reader.result), file.name));
        reader.readAsDataURL(file);
      };
      document.body.appendChild(input);
      input.click();
    });
  };
})();
