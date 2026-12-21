const TECH_KEYWORDS =
  /ai|llm|gpt|claude|gemini|deepseek|kimi|glm|openclaw|cursor|codex|copilot|trae|harness|prompt|token|rag|mcp|a2a|agent|skill|embedding|向量|微调|lora|模型|大模型|智能体|提示词|知识库|编程|代码|写代码|程序|开发|前端|后端|全栈|java|python|golang|go语言|c\+\+|javascript|typescript|react|vue|spring|node|数据库|mysql|redis|算法|接口|api|框架|部署|服务器|bug|报错|面试|八股|简历|实习|校招|秋招|offer|学习路线|怎么学|转行|vibe/i;

const QUESTION_PATTERN = /[?？]|吗$|呢$|怎么|如何|为什么|为啥|什么|哪个|哪些|能不能|可以吗|是否|区别|推荐/;

/**
 * 给弹幕打「话题分」，调度时优先回答编程和 AI 问题。
 * 只是排序加权，不会丢弃闲聊。
 */
export function topicBoost(text: string): number {
  const tech = TECH_KEYWORDS.test(text);
  const question = QUESTION_PATTERN.test(text);
  if (tech && question) return 30;
  if (tech) return 12;
  if (question) return 5;
  return 0;
}

export function isTechQuestion(text: string): boolean {
  return topicBoost(text) >= 30;
}
