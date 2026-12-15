# 基于官方已发布镜像，覆盖后端编译产物（最新 alpha 源码离线编译）。
# 保留镜像内原有的 dist/src/public 与 dist/src/static（前端静态资源）。
# 构建时不联网：`podman build --pull=false -t localhost/kikoeru-patched:random-v2 -f docker/patched.Dockerfile .`
FROM docker.io/number17/kikoeru:latest

# 覆盖后端全部编译产物（含 metadata 随机排序补丁）。
# 见同目录 patch/ 与 src/ 源码。
COPY dist-src/ /usr/src/kikoeru/dist/src/
