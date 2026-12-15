# 在官方已构建镜像的基础上，覆盖随机排序补丁。
# 构建时不联网：`podman build --pull=false -t localhost/kikoeru-patched:random-v1 -f docker/patched.Dockerfile .`
FROM docker.io/number17/kikoeru:latest

# 由 src/routes/randomOrder.ts + src/routes/metadata.ts 编译产出。
COPY docker/patch/metadata.js /usr/src/kikoeru/dist/src/routes/metadata.js
COPY docker/patch/randomOrder.js /usr/src/kikoeru/dist/src/routes/randomOrder.js
