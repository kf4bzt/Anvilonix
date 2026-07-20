# ansible-playbooks

Storage for ansible playbooks used in my home lab environment for tasks such as the following.

- Package installation
- SSH Modifications
- System and application updates
- and much more

I created a test ansible server to build out playbook and test automation. The IP address of the test server is 192.168.2.188

```
kf4bzt@ansible-lab:~$ ansible --version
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