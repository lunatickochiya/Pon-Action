#!/bin/sh

# 配置路径
PASSFILE="/etc/openvpn/server/psw-file"
LOG_FILE="/etc/openvpn/openvpn-password.log"
TIME_STAMP=$(date "+%Y-%m-%d %T")

# OpenVPN 会将生成的临时配置下发路径作为第一个参数传递给脚本
TARGET_CONF="$1"

# 在开启 username-as-common-name 后，common_name 变量就是用户名
USER_NAME="$common_name"

if [ -n "$USER_NAME" ]; then
    # 从 psw-file 中获取第3列的固定 IP
    STATIC_IP=$(awk -v u="$USER_NAME" '!/^;/&&!/^#/&&$1==u{print $3;exit}' ${PASSFILE})

    if [ -n "$STATIC_IP" ]; then
        # 将 ifconfig-push 指令写入 OpenVPN 提供的临时配置文件
        # 掩码需与 server.conf 中的网段掩码一致
        echo "ifconfig-push ${STATIC_IP} 255.255.255.0" > "$TARGET_CONF"
        echo "${TIME_STAMP}: [CONNECT] IP分配: 用户=$USER_NAME, IP=$STATIC_IP" >> ${LOG_FILE}
    else
        echo "${TIME_STAMP}: [CONNECT] 动态IP: 用户=$USER_NAME 未配置固定地址" >> ${LOG_FILE}
    fi
else
    echo "${TIME_STAMP}: [CONNECT] 错误: 无法获取 common_name 变量" >> ${LOG_FILE}
fi

exit 0
