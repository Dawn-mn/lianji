# 用官方 Node 镜像做底，体积小（alpine 约 50MB）
FROM node:22-alpine

WORKDIR /app

# 先只拷依赖清单：这样改代码时不会重新装依赖，构建快很多
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# 再拷代码
COPY . .

# 数据目录（歌单落盘）和音频缓存，用 volume 挂出来才不会随容器删除而丢
RUN mkdir -p /app/data /app/cache/audio

ENV PORT=8080 \
    HOST=0.0.0.0 \
    NODE_ENV=production

EXPOSE 8080

# 健康检查：docker ps 里会显示 healthy，反代也依赖这个判断
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:8080/api/health || exit 1

CMD ["node", "server.js"]
