import type { MetadataRoute } from 'next';

/** Lets a phone add SunOS to the home screen and open it without browser chrome. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'SunOS', short_name: 'SunOS', description: '规划人生、搭建知识、自动化日常的个人操作系统。',
    start_url: '/', scope: '/', display: 'standalone', orientation: 'portrait', lang: 'zh-CN',
    background_color: '#0f0f12', theme_color: '#0f0f12',
    icons: [{ src: '/logo.png', sizes: 'any', type: 'image/png' }],
  };
}
