import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const win = path.win32;
const root = 'C:\\Offline Test\\maitian-analytics';
const legacy = win.join(win.dirname(root), 'mdldm-maitian');
const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const scripts = [
  ['1-demo', 'demo.mjs', ''],
  ['2-login', 'hub.mjs', ' login'],
  ['3-doctor', 'hub.mjs', ' doctor %*'],
  ['4-start', 'hub.mjs', ' daemon'],
].map(([id, file, args]) => ({ id, file, args, text: read('scripts/windows/' + id + '.bat') }));

// 只解析入口指向和控制顺序，不执行登录、体检或常驻服务。
function resolveEntry({ id, text, file, args }, files, override, cwd = root) {
  assert.doesNotMatch(text, /mdldm-maitian|MAITIAN_HOME|USERPROFILE|wizard|安装向导|^\s*(?:md|mkdir)\s/im);
  assert.match(text, /^setlocal\b.*DisableDelayedExpansion$/im);
  assert.match(text, /^chcp 65001 >nul$/im);
  const expr = text.match(/^for %%I in \("(%~dp0\.\.\\\.\.)"\) do set "APP_DIR=%%~fI"$/im);
  assert.ok(expr, id);
  const dir = win.resolve(expr[1].replace('%~dp0', win.join(root, 'scripts', 'windows') + '\\'));
  const cd = text.indexOf('cd /d "%APP_DIR%" || exit /b 1');
  const launch = 'node src\\' + file + args;
  assert.deepEqual(text.match(/^node src\\.*$/gm), [launch]);
  assert.ok(cd > expr.index && cd < text.indexOf(launch));
  assert.ok(text.includes('if not exist "%APP_DIR%\\src\\' + file + '" ('));
  const entry = win.join(dir, 'src', file);
  assert.ok(files.has(entry));
  if (!args) {
    assert.doesNotMatch(text, /MAITIAN_CONFIG|hub\.mjs/);
    return { entry };
  }
  const fallback = text.match(/^if not defined MAITIAN_CONFIG set "MAITIAN_CONFIG=(%APP_DIR%\\config\.json)"$/im);
  const stop = text.match(/^if not exist "%MAITIAN_CONFIG%" \(\n[^)]*README-L1\.md[^)]*\n  exit \/b 1\n\)$/im);
  assert.ok(fallback && stop && fallback.index < stop.index && stop.index < cd);
  assert.ok(text.indexOf('node -e "') > cd && text.indexOf('node -e "') < text.indexOf(launch));
  assert.match(text.slice(cd, text.indexOf(launch)), /if errorlevel 1 \(\n[^)]*exit \/b 1\n\)/i);
  const requested = override || fallback[1].replace('%APP_DIR%', dir);
  if (!win.isAbsolute(requested)) {
    const absolute = text.match(/^for %%I in \("%MAITIAN_CONFIG%"\) do set "MAITIAN_CONFIG=%%~fI"$/im);
    assert.ok(absolute && absolute.index > stop.index && absolute.index < cd,
      id + ' 必须在切换目录前将配置路径转为绝对路径');
  }
  const config = win.resolve(cwd, requested);
  return files.has(config) ? { entry, config } : { stopped: true };
}

const layout = (dir, config = true) => ['src\\demo.mjs', 'src\\hub.mjs', ...(config ? ['config.json'] : [])]
  .map(name => win.join(dir, name));

for (const both of [false, true]) {
  test(both ? '新旧目录并存，只启动当前副本' : '独立新目录含空格，四个入口都从脚本自身定位', () => {
    const files = new Set([...layout(root), ...(both ? layout(legacy) : [])]);
    for (const script of scripts) {
      const selected = resolveEntry(script, files);
      assert.equal(selected.entry, win.join(root, 'src', script.file));
      if (script.args) assert.equal(selected.config, win.join(root, 'config.json'));
    }
  });
}

test('缺配置时只允许演示，指定配置优先且失效时不回退', () => {
  const files = new Set([...layout(root, false), ...layout(legacy)]);
  const custom = 'D:\\My Settings\\local.json';
  for (const script of scripts) {
    if (!script.args) {
      assert.equal(resolveEntry(script, files).entry, win.join(root, 'src', 'demo.mjs'));
      continue;
    }
    assert.deepEqual(resolveEntry(script, files), { stopped: true });
    assert.equal(resolveEntry(script, new Set([...files, custom]), custom).config, custom);
    assert.deepEqual(resolveEntry(script, new Set(layout(root)), custom), { stopped: true });
    const cwd = 'D:\\Caller & Settings!';
    const relative = 'My Settings\\local.json';
    const outside = win.join(cwd, relative);
    const inside = win.join(root, relative);
    const both = new Set([...files, outside, inside]);
    assert.equal(resolveEntry(script, both, relative, cwd).config, outside);
    both.delete(outside);
    assert.deepEqual(resolveEntry(script, both, relative, cwd), { stopped: true });
  }
});

test('三个入口拒绝错误设置、空口令和示例口令，检查过程不写数据或输出口令', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'L1 settings '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = path.join(dir, 'local settings.json');
  const guards = scripts.slice(1).map(({ text }) => text.match(/^node -e "([^"]+)"$/m)?.[1]);
  assert.ok(guards[0] && new Set(guards).size === 1);
  const sample = JSON.parse(read('config.maitian-l1.example.json'));
  const withKey = key => ({ ...sample, web: { ...sample.web, key } });
  const examples = [
    JSON.parse(read('config.example.json')).web.key,
    read('README-L1.md').match(/\?key=([^`&\s]+)/)[1],
  ];
  assert.ok(examples.every(value => typeof value === 'string' && value.trim()));
  assert.equal(new Set(examples).size, 2);
  const valid = withKey(randomBytes(32).toString('hex'));
  function check(value, expected) {
    fs.writeFileSync(config, value ? JSON.stringify(value) : '{');
    for (const [index, guard] of guards.entries()) {
      const result = spawnSync(process.execPath, ['-e', guard], {
        cwd: dir, env: { ...process.env, MAITIAN_CONFIG: config }, encoding: 'utf8', timeout: 5000,
      });
      assert.equal(result.status, expected, scripts[index + 1].id);
      assert.equal(result.stdout + result.stderr, '');
      assert.deepEqual(fs.readdirSync(dir), [path.basename(config)]);
    }
  }
  for (const value of [null, sample, withKey('  '), withKey(42), { ...valid, readOnly: false },
    { ...valid, plugin: 'store' }]) check(value, 1);
  for (const key of [...examples, 'changeme', 'your-password']) {
    check(withKey(key), 1);
    check(withKey(' \t' + key.toLowerCase() + ' '), 1);
    check(withKey(' ' + key.toUpperCase() + '\n'), 1);
  }
  check(valid, 0);
  check(withKey(randomBytes(32).toString('base64')), 0);
  check(withKey('custom ! ' + examples[1] + ' & local'), 0);
});

test('启动提示和贡献指南只引用包内文档，测试命令按文件运行', () => {
  const guide = read('CONTRIBUTING.md');
  assert.ok(guide.split('\n')[20].includes('node --test tests/*.test.mjs'));
  assert.ok(guide.includes('README.md#先跑离线测试') && guide.includes('README-L1.md'));
  assert.match(read('README.md'), /^## 先跑离线测试$/m);
  for (const [, dest] of guide.matchAll(/\]\((?!https?:)([^)#]+)(?:#[^)]*)?\)/g)) read(dest);
  for (const { text } of scripts) {
    assert.match(text, /README-L1\.md/);
    for (const ref of text.match(/[\w.-]+\.md\b/g) || []) read(ref);
  }
  for (const phrase of ['web.key', 'config.json', 'config.maitian-l1.example.json', '0600']) {
    assert.ok(scripts[3].text.includes(phrase));
  }
});
