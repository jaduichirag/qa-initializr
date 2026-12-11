import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class FolderError extends Error {}

/** Files that mark a folder as a Playwright or Selenium project, as detectProject looks for them. */
const projectFiles = ['package.json', 'requirements.txt', 'pyproject.toml', 'pom.xml', 'build.gradle', 'Gemfile'];

export interface FolderListing {
  /** The folder that is listed, as a full path. */
  dir: string;
  /** The folder above it, or null at the top of a drive. */
  parent: string | null;
  folders: Array<{ name: string, path: string, project: boolean }>;
  /** Places to start from: the home folder, the current folder and, on Windows, each drive. */
  places: Array<{ label: string, path: string }>;
  truncated: boolean;
}

const maxFolders = 1000;

function looksLikeProject(dir: string): boolean {
  try {
    const names = fs.readdirSync(dir);
    return names.some(name => projectFiles.includes(name) || name.endsWith('.csproj'));
  } catch {
    return false;
  }
}

/** The places to start browsing from. */
export function folderPlaces(platform = process.platform): Array<{ label: string, path: string }> {
  const places = [{ label: 'Home', path: os.homedir() }, { label: 'Current folder', path: process.cwd() }];
  if (platform === 'win32') {
    for (let code = 67; code <= 90; code++) {
      const drive = `${String.fromCharCode(code)}:\\`;
      if (fs.existsSync(drive))
        places.push({ label: `${String.fromCharCode(code)}:`, path: drive });
    }
  } else {
    places.push({ label: '/', path: '/' });
  }
  return places;
}

/** The folders in a folder, for the folder picker. Only names: no file is read. */
export function listFolders(input: unknown): FolderListing {
  const text = typeof input === 'string' ? input.trim().replace(/^"(.*)"$/, '$1') : '';
  const dir = path.resolve(text || process.cwd());
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new FolderError(code === 'ENOENT' ? `The folder ${dir} does not exist.`
      : code === 'ENOTDIR' ? `${dir} is a file, not a folder.`
      : code === 'EPERM' || code === 'EACCES' ? `The folder ${dir} cannot be opened: no permission.`
      : `The folder ${dir} cannot be opened.`);
  }
  const folders = entries
    // Hidden folders and Windows system folders are left out; their path can still be typed.
    .filter(e => e.isDirectory() && !e.name.startsWith('.') && !/^(\$Recycle\.Bin|System Volume Information|node_modules|__pycache__)$/i.test(e.name))
    .map(e => e.name)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
  const shown = folders.slice(0, maxFolders).map(name => {
    const full = path.join(dir, name);
    return { name, path: full, project: looksLikeProject(full) };
  });
  const parent = path.dirname(dir);
  return { dir, parent: parent === dir ? null : parent, folders: shown, places: folderPlaces(), truncated: folders.length > maxFolders };
}

/** Makes a new folder inside `parent`, for the folder picker's New folder button. */
export function makeFolder(parentInput: unknown, nameInput: unknown): string {
  const parent = path.resolve(String(parentInput ?? ''));
  const name = typeof nameInput === 'string' ? nameInput.trim() : '';
  if (!name || name.length > 100 || /[<>:"/\\|?*\u0000-\u001f]/.test(name) || name === '.' || name === '..' || /[. ]$/.test(name))
    throw new FolderError('A folder name cannot be empty, end with a dot or space, or have any of these: < > : " / \\ | ? *');
  if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory())
    throw new FolderError(`The folder ${parent} does not exist.`);
  const full = path.join(parent, name);
  if (fs.existsSync(full))
    throw new FolderError(`${name} already exists in ${parent}.`);
  fs.mkdirSync(full);
  return full;
}
