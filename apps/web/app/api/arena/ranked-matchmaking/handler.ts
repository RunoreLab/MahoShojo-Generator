import type { NextRequest } from 'next/server';

type ApiErrorResponse = { success: false; error: string };
async function handler(req: NextRequest): Promise<Response> {
  if (req.method !== 'POST') {
    const body = { success: false, error: 'Method Not Allowed' } satisfies ApiErrorResponse;
    return new Response(JSON.stringify(body), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const message = '旧匹配接口已下线。请在严格排位中选择一张自己的角色卡，点击开始生成后由服务器匹配。';
  const body = { success: false, error: message } satisfies ApiErrorResponse;
  return new Response(JSON.stringify(body), {
    status: 410,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export const appRouteHandler = handler;
export default appRouteHandler;
