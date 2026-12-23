/* global module */
/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  setupFiles: ['<rootDir>/test_helpers/obsidianDomPolyfill.ts'],
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/externals/'],
  moduleNameMapper: {
    '\\.css$': '<rootDir>/__mocks__/styleMock.js',
    '\\.md$': '<rootDir>/__mocks__/mdMock.js',
    '^obsidian-journals-api$': '<rootDir>/__mocks__/obsidianJournalsApi.js',
    '^zod$': '<rootDir>/src/stubs/zod-lite.ts',
    '^preact$': '<rootDir>/node_modules/preact/dist/preact.js',
    '^preact/hooks$': '<rootDir>/node_modules/preact/hooks/dist/hooks.js'
  }
};
