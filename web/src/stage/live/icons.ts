/** 底部推荐栏优先使用产品自己的图标，其余产品沿用品牌图标。 */
const CODEFATHER = '/icons/codefather.png';
const MIANSHIYA = '/icons/mianshiya.jpg';
const AI_LEARN = '/icons/ai-learn.svg';
const GITHUB = '/icons/github.svg';

const RESOURCE_ICON: Record<string, string> = {
  // 编程导航系
  dogyupi: CODEFATHER,
  codefather: CODEFATHER,
  bootcamp: CODEFATHER,
  algo: CODEFATHER,
  codecopy: '/icons/codecopy.ico',
  laoyujianli: '/icons/laoyujianli.png',
  // 面试鸭系
  mianshiya: MIANSHIYA,
  mianduoduo: '/icons/mianduoduo.png',
  getoffer: MIANSHIYA,
  // AI 系
  'ai-nav': CODEFATHER,
  'vibe-coding': CODEFATHER,
  'ai-course': CODEFATHER,
  'ai-model-world': AI_LEARN,
  vibefather: '/icons/vibefather.svg',
  memecub: '/icons/memecub.svg',
  // GitHub 开源
  'ai-guide': GITHUB,
};

export function resourceIcon(id: string): string {
  return RESOURCE_ICON[id] ?? CODEFATHER;
}
