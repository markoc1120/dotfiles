#!/bin/bash

choice=$(printf 'Lock\nLogout\nSuspend\nReboot\nShutdown\n' | rofi -dmenu -p Power)

case "$choice" in
    "Lock")
        loginctl lock-session ;;
    "Logout")
        swaymsg exit ;;
    "Suspend")
        systemctl suspend ;;
    "Reboot")
        systemctl reboot ;;
    "Shutdown")
        systemctl poweroff ;;
esac
