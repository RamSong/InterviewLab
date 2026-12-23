InterviewLab 腾讯云 ASR 词表
热词：UTF-8 无 BOM，词|权重，每行一条。00 为综合表，其他按岗位选择，不要求全部导入。
替换词：候选误识别|目标术语；未基于真实录音验证。后台样例图片未能读取，上传前请下载控制台样例确认左右方向。建议先只用热词，再根据实测筛选替换规则。
热词权重为5或7，无超级热词。特殊标点术语应在应用层按上下文处理，例如 C++、C#。
实时识别请求传 hotword_id 和 replace_text_id；其他接口按对应文档。
数量：
hot_00_general: 1000
hot_01_backend: 239
replace_01_backend: 34
hot_02_frontend_mobile: 235
replace_02_frontend_mobile: 30
hot_03_database_data: 214
replace_03_database_data: 31
hot_04_ai_algorithm: 247
replace_04_ai_algorithm: 38
hot_05_cloud_security: 237
replace_05_cloud_security: 33
hot_06_testing_embedded: 220
replace_06_testing_embedded: 30
hot_07_cs_product: 224
replace_07_cs_product: 21