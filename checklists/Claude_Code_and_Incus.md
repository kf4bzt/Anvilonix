One fun thing to do with AI in a home lab environment is to have Claude Code control and manage an Incus containerization cluster. What I mean to allowing Claude Code to take care of the daily tasks that you would be doing such as container installations, updates, package installation, etc. To make these processes work, you have to be very specific in what you want Claude Code to do. Think of this as using a checklist to do the installation but you are feeding Claude Code the checklist steps. For example, if we want Claude Code to install a new container using an Ubuntu 26.04 image, we could say something like the following.

---
As a linux systems administrator, I want you to create an Ubuntu 26.04 container name Ubuntu-Test01 on the 192.168.1... incus cluster. After the container has been created, make sure that all updates are applied for the operating system. Install the packages curl,wget,git,nano,vim,net-tools, and tmux. Create an administrator user called admin with sudo access. Create an ansible user account with sudo access and no password requirements. 
---

The above is having Claude Code build us a base Ubuntu 26.04 server with some basics that we use during our daily build process. We can add more steps to it depending on what we are building. Below shows how we can have Claude Code build us a Docker Server using an Incus container.

---
As a linux systems administrator, I want you to create an Ubuntu 26.04 container name Ubuntu-Test01 on the 192.168.1... incus cluster. After the container has been created, make sure that all updates are applied for the operating system. Install the packages curl,wget,git,nano,vim,net-tools, tmux and docker. Create an administrator user called admin with sudo access. The admin user needs to also be part of the docker group. Create an ansible user account with sudo access and no password requirements.
---

