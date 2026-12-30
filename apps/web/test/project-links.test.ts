import { describe, expect, it } from 'vitest';
import { splitProjectPaths } from '../src/project-links';

describe('splitProjectPaths', () => {
  it('leaves plain text unchanged', () => {
    expect(splitProjectPaths('No project link here.')).toEqual([
      { type: 'text', text: 'No project link here.' },
    ]);
  });

  it('renders /projects/<id> paths as links while keeping surrounding text', () => {
    const text = 'Started. Open /projects/prj_abc123 to see status (revision 1).';
    expect(splitProjectPaths(text)).toEqual([
      { type: 'text', text: 'Started. Open ' },
      { type: 'link', text: '/projects/prj_abc123', to: '/projects/prj_abc123' },
      { type: 'text', text: ' to see status (revision 1).' },
    ]);
  });

  it('splits multiple links and ignores paths without a project id', () => {
    const text = '/projects/prj_one and /projects/prj-two/files and /projects/';
    expect(splitProjectPaths(text)).toEqual([
      { type: 'link', text: '/projects/prj_one', to: '/projects/prj_one' },
      { type: 'text', text: ' and ' },
      { type: 'link', text: '/projects/prj-two', to: '/projects/prj-two' },
      { type: 'text', text: '/files and /projects/' },
    ]);
  });
});
