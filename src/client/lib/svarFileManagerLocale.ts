// Agentboard's wording and menu set for the SVAR file manager. The upstream
// Chinese locale is machine translated, so both languages are defined here.
import { getMenuOptions } from '@svar-ui/react-filemanager'
import type { IFileMenuOption, IParsedEntity, TContextMenuType } from '@svar-ui/react-filemanager'

const EN: Record<string, string> = {
  'My files': 'Root',
  'Add New': 'New',
  Ok: 'OK',
  Cancel: 'Cancel',
  'Delete files': 'Delete files',
  Files: 'Files',
  Folder: 'Folder',
  'Back to parent folder': 'Back to parent folder',
  Information: 'Information',
  Found: 'Found',
  'Are you sure you want to delete these items:': 'Are you sure you want to delete these items:',
  'Enter file name': 'Enter file name',
  'Enter folder name': 'Enter folder name',
  Result: 'Result',
  Search: 'Search',
  'Search results in': 'Search results in',
  'Add new file': 'New file',
  'Add new folder': 'New folder',
  'Upload file': 'Upload files',
  Size: 'Size',
  Name: 'Name',
  Type: 'Type',
  Date: 'Modified',
  Rename: 'Rename',
  Cut: 'Cut',
  Delete: 'Delete',
  Copy: 'Copy',
  Paste: 'Paste',
  Download: 'Download',
  Count: 'Count',
  folder: 'folder',
  folders: 'folders',
  file: 'file',
  files: 'files',
  'Multiple files': 'Multiple files',
  multiple: 'multiple',
  Preview: 'Preview',
  of: 'of',
  used: 'used',
  'Select file or folder to view details': 'Select a file or folder to view details',
  'Looks like nothing is here': 'This folder is empty',
  'Unknown file': 'Unknown file',
  'A miniature file preview': 'A miniature file preview',
}

const ZH: Record<string, string> = {
  'My files': '根目录',
  'Add New': '新建',
  Ok: '确定',
  Cancel: '取消',
  'Delete files': '删除文件',
  Files: '文件',
  Folder: '文件夹',
  'Back to parent folder': '返回上一级',
  Information: '信息',
  Found: '找到',
  'Are you sure you want to delete these items:': '确定要删除以下项目吗：',
  'Enter file name': '输入文件名',
  'Enter folder name': '输入文件夹名',
  Result: '结果',
  Search: '搜索',
  'Search results in': '搜索范围',
  'Add new file': '新建文件',
  'Add new folder': '新建文件夹',
  'Upload file': '上传文件',
  Size: '大小',
  Name: '名称',
  Type: '类型',
  Date: '修改时间',
  Rename: '重命名',
  Cut: '剪切',
  Delete: '删除',
  Copy: '复制',
  Paste: '粘贴',
  Download: '下载',
  Count: '数量',
  folder: '个文件夹',
  folders: '个文件夹',
  file: '个文件',
  files: '个文件',
  'Multiple files': '多个文件',
  multiple: '多个',
  Preview: '预览',
  of: '/',
  used: '已用',
  'Select file or folder to view details': '选择文件或文件夹以查看详情',
  'Looks like nothing is here': '这个文件夹是空的',
  'Unknown file': '未知文件',
  'A miniature file preview': '文件缩略预览',
}

export function fileManagerWords(language: string): { filemanager: Record<string, string> } {
  return { filemanager: language.startsWith('zh') ? ZH : EN }
}

// The backend has no copy/move endpoints and no empty-file creation yet.
const HIDDEN_ACTIONS = new Set(['copy', 'move', 'paste', 'add-file'])

// Upstream "add" options use Material Design Icons classes that are not bundled.
const ICON_OVERRIDES: Record<string, string> = {
  'add-folder': 'wxi-folder',
  upload: 'wxi-upload',
}

export function fileMenuOptions(
  mode: TContextMenuType,
  _item?: IParsedEntity
): IFileMenuOption[] | false {
  const options: IFileMenuOption[] = []
  for (const option of getMenuOptions(mode) as IFileMenuOption[]) {
    if (typeof option.id === 'string' && HIDDEN_ACTIONS.has(option.id)) continue
    const isSeparator = option.comp === 'separator'
    if (isSeparator && (!options.length || options.at(-1)?.comp === 'separator')) continue
    const icon = typeof option.id === 'string' ? ICON_OVERRIDES[option.id] : undefined
    options.push(icon ? { ...option, icon } : option)
  }
  while (options.at(-1)?.comp === 'separator') options.pop()
  return options.length ? options : false
}
