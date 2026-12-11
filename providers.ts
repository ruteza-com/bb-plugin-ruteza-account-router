export const apiProviders = {
  "OpenAI API": {
    base: "https://api.openai.com/v1",
    headers: (key:string):Record<string,string> => ({authorization:`Bearer ${key}`}),
  },
  Claude: {
    base: "https://api.anthropic.com/v1",
    headers: (key:string):Record<string,string> => ({"x-api-key":key,"anthropic-version":"2023-06-01"}),
  },
  Gemini: {
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    headers: (key:string):Record<string,string> => ({authorization:`Bearer ${key}`}),
  },
};
export type ApiProvider = keyof typeof apiProviders;
