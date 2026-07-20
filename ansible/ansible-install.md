Depending on the operating system, there are a few ways to install ansible for your automation processes. I will be an Ubuntu 24.04 Server for this build.

Make sure your server is up to day:

```
- sudo apt update && sudo apt upgrade -y
```

I will install some core packages that I use in every build:

NOTE: This will also be taken care of later in an ansible playbook.

```
- sudo apt install curl git wget nano vim net-tools qemu-guest-agent -y
```

Now, we will install the ansible package:

```
- sudo apt install -y ansible-core
```

To make sure that ansible is installed, you can check the version.

```
ansible --version
ansible [core 2.16.3]
  config file = None
  configured module search path = ['/home/kf4bzt/.ansible/plugins/modules', '/usr/share/ansible/plugins/modules']
  ansible python module location = /usr/lib/python3/dist-packages/ansible
  ansible collection location = /home/kf4bzt/.ansible/collections:/usr/share/ansible/collections
  executable location = /usr/bin/ansible
  python version = 3.12.3 (main, Mar  3 2026, 12:15:18) [GCC 13.3.0] (/usr/bin/python3)
  jinja version = 3.1.2
  libyaml = True
```
