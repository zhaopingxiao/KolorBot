import assert from 'node:assert/strict';
import test from 'node:test';
import { looksLikeNewTask } from '../src/topic-classifier.js';

test('treats imperative tasks as new topics but keeps follow-ups', () => {
  assert.equal(looksLikeNewTask('帮我给C:\\Users\\jiayi下的文件与文件夹按从大到小排序'), true);
  assert.equal(looksLikeNewTask('清理三个项目吧'), true);
  assert.equal(looksLikeNewTask('扫描一下工作区'), true);
  assert.equal(looksLikeNewTask('继续'), false);
  assert.equal(looksLikeNewTask('刚才那个再改一下'), false);
  assert.equal(looksLikeNewTask('这个文件再检查一下'), false);
  assert.equal(looksLikeNewTask('你好'), false);
});
