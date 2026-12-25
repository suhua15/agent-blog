// PM2 启动配置：单实例 fork，SQLite 单写者下多进程无收益（见 docs/topics/部署与运维 §4）
module.exports = {
  apps: [
    {
      name: 'agent-blog',
      script: 'node_modules/next/dist/bin/next',
      args: 'start -p 3000',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '512M',
      time: true,
      env: { NODE_ENV: 'production' },
    },
  ],
};
