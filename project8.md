⓼ Metrics: JWT Pizza Service
🔑 Key points

Modify your CI pipeline to provide access to Grafana from the JWT Pizza Service.
Record specific metrics from the service.
Create a dashboard to visualize the metrics.
Use Curl to simulate real traffic.
course overview

Prerequisites
Before you start work on this deliverable make sure you have read all of the preceding instruction topics and have completed all of the dependent exercises (topics marked with a ☑). This includes:

Metrics
☑ Grafana
☑ Grafana metrics
Visualizing metrics
Simulating traffic
Failing to do this will likely slow you down as you will not have the required knowledge to complete the deliverable.

Getting started
Metrics are the "vital signs" of your JWT Pizza Service. They allow you to move from guessing how your application is performing to having concrete data. Without metrics, you wouldn't know if a slow pizza checkout is caused by a bottleneck in your database or a delay in JWT authentication.

Metrics Collector
Pizza Service
User
Request /api/order
Process Order
Increment "order_count"
Record "request_latency"
200 OK (Pizza Ordered!)
Key reasons why metrics are essential for your service:

Visibility: Real-time monitoring of system health (e.g., CPU usage, memory).
Performance Tracking: Measuring Latency (how long an order takes) and Throughput (how many orders per second).
Error Detection: Identifying spikes in 4xx or 5xx HTTP status codes immediately.
Business Value: Tracking "pizzas sold" to understand user behavior and service growth.
In your fork of the Pizza Service code use what you learned about Grafana metrics to create visualizations that demonstrate all of the following required metrics.

Required metrics
While this list specifies all of the required metrics, the images are just examples. You should explore the full function of Granfana visualizations and come up with something that exemplifies your personality. You should also feel free to add any other metrics that will increase your confidence in the system.

HTTP requests by method/minute

alt text

Total requests
GET, PUT, POST, and DELETE requests
Active users

alt text

Authentication attempts/minute

alt text

Successful
Failed
CPU and memory usage percentage

alt text

Pizzas

alt text

Sold/minute
Creation failures
Revenue/minute
Latency

alt text

Service endpoint
Pizza creation
Modifying the application code
You are going to have to modify the jwt-pizza-service code in order to add observability. You want to keep modifications to the development team's work to a minimum. If you change things too much, then your observability code makes it hard to understand your application code.

Try to use design patterns and principles such as middleware and modularity to isolate your changes as much as possible.

Getting started
This assignment should feel similar to the exercises you have already completed. However, there are a lot of different metrics that are required, and it will take some time to figure out how to gather the metrics, instrument the code, and finally create the visualizations. Here are some suggestions about how to get started.

Add Grafana credentials to config.js
Modify your service's config.js file to contain the Grafana credentials. Note that the API_KEY provided by Grafana actually contains both the User ID and the API key. Split those values up when you convert them into your configuration file. This should look something like what is given below. You can then reference these configuration settings from your code just like you did for the database settings.

js

  metrics: {
     source: 'jwt-pizza-service-dev',
     endpointUrl: 'https://logs-prod-006.grafana.net/loki/api/v1/push',
     accountId: '1032529',
     apiKey: 'glc_3333333333333',
   }
NOTE

You want your development environment to use a different source so that you don't mix metrics from different environments. In the example shown above the source is set to jwt-pizza-service-dev.

Modify CI pipeline
Because you added new configuration to the JWT Service, you will need to also enhance your GitHub Actions workflow to have the new metrics configuration fields.

Secret	Description	Example
METRICS_ENDPOINT_URL	Your Grafana endpoint URL	https://otlp-gateway-prod-us-east-0.grafana.net/otlp/v1/metrics
METRICS_ACCOUNT_ID	Your Grafana account ID	2089751
METRICS_API_KEY	Your Grafana API key	glc_123456789
Note that because this configuration is being deployed to your production environment you want to set the source to something different than your development environment. In this case jwt-pizza-service without the -dev suffix.

yml

- name: Write config file
  run: |
    echo "module.exports = {
      jwtSecret: '${{ secrets.JWT_SECRET }}',
      db: {
        connection: {
          host: '127.0.0.1',
          user: 'root',
          password: 'tempdbpassword',
          database: 'pizza',
          connectTimeout: 60000,
        },
        listPerPage: 10,
      },
      factory: {
        url: 'https://pizza-factory.cs329.click',
        apiKey: '${{ secrets.FACTORY_API_KEY }}',
      },
      metrics: {
        source: 'jwt-pizza-service',
        endpointUrl: '${{ secrets.METRICS_ENDPOINT_URL, }}',
        apiKey: '${{ secrets.METRICS_API_KEY }}',
        accountId: '${{ secrets.METRICS_ACCOUNT_ID_KEY }}',
      },            
    };" > src/config.js
Create metrics.js
Create a file named metrics.js in the src directory. Use this file for all the code necessary to interact with Grafana. This may be somewhat similar to what you created in the Visualizing Metrics instruction. However, it will need to be more complex than what was presented in the instruction because it will have to supply metrics for more than just HTTP requests.

Add endpoint request metrics code
Modify your Express application routers to report on the request related metrics. If you expose an Express middleware function from your metrics class, this will give you a good start on providing metrics generated by any incoming HTTP requests.

js

app.use(metrics.requestTracker);
Add system metrics code
Modify metrics.js to periodically report on the system metrics. You can get metrics from the operating system in node.js with the os module as demonstrated in the following code.

js

const os = require('os');

function getCpuUsagePercentage() {
  const cpuUsage = os.loadavg()[0] / os.cpus().length;
  return cpuUsage.toFixed(2) * 100;
}

function getMemoryUsagePercentage() {
  const totalMemory = os.totalmem();
  const freeMemory = os.freemem();
  const usedMemory = totalMemory - freeMemory;
  const memoryUsage = (usedMemory / totalMemory) * 100;
  return memoryUsage.toFixed(2);
}
Add purchase metrics code
The metrics that track your purchases will require that you calculate information whenever a purchase is made. This includes how long it took for the Pizza Factory to respond to the request to make a pizza, how many were made, how much it cost, and if it was successful.

The capturing of these metrics will probably not use the middleware pattern that you used to capture endpoint requests metrics. Instead add a simple function to your metrics code that can be called when a pizza is purchased.

Buy pizza pseudo code
js

const metrics = require('./metrics');

orderRouter.post('/', (req, res) => {
    if (purchase pizza from factory) {
      metrics.pizzaPurchase(success, latency, price);
    } else {
      metrics.pizzaPurchase(failure, latency, 0);
    }
  }
);
NOTE

You can make a pizza purchase fail and take a long time by ordering more than 20 pizzas in a single order.

Periodic reporting
You can use the JavaScript setInterval function to collect and report the request, auth, user, system, and purchase metrics to Grafana. This could look something like the following, but do whatever fits the design of your code.

Send metrics pseudo code
js

function sendMetricsPeriodically(period) {
  const timer = setInterval(() => {
    try {
      const metrics = new OtelMetricBuilder();
      metrics.add(httpMetrics);
      metrics.add(systemMetrics);
      metrics.add(userMetrics);
      metrics.add(purchaseMetrics);
      metrics.add(authMetrics);

      metrics.sendToGrafana();
    } catch (error) {
      console.log('Error sending metrics', error);
    }
  }, period);
}
Simulating traffic
You will need some traffic to your website in order to demonstrate that the visualizations are working. The easiest way to do this, is to follow the Simulating traffic instruction.

⭐ Deliverable
In order to demonstrate your mastery of the concepts for this deliverable, complete the following.

Navigate to your Grafana dashboard. If it says Exit edit in the top right corner then make sure you exit edit mode.

Important: Select a time range at demonstrates your metrics displaying interesting values from your generated traffic.

Click on the Share button and select Share externally.

alt text

Acknowledge the warning.

alt text

Enable the settings to allow people to change the time range and display annotations. You must enable this ability so that the reviews can examine your work.

alt text

Copy the external link.

Open an incognito window and test the link to make sure it renders the dashboard with the correct time range.

Once this is all working you should have something like this:alt text

IMPORTANT

The time-range makes it possible for the reviewer to grade your work. Without the time range, your submission may be rejected. The URL must generate a dashboard, in an incognito window, that shows a time range when your metrics were correctly recording the required pizza data.

⓼ Metrics deployment

Once you have completed this deliverable, submit the URL of your public metrics dashboard.

Example: https://youraccounthere.grafana.net/public-dashboards/b66ffb7c594a4dd381724ec6da3e67d3

This will do an initial check of your submission and then pass it on for final grading.

Enter URL here...
Get feedback
Percent	Item
Prerequisite 0%	Grafana Dashboard is public and users can edit time range
10%	HTTP requests by method/minute (2 points for each of GET, PUT, POST, DELETE, and total)
10%	Active users
10%	Authentication attempts/minute (5 points for successful and 5 for failed)
10%	CPU Usage percentage
10%	Memory usage percentage
10%	Pizzas Sold/minute
10%	Pizza Creation failures
10%	Revenue/minute
10%	Service endpoint latency
10%	Pizza creation latency
Congratulations! You have provided significant observability for your JWT Pizza Service. Time to go celebrate. I'm thinking tacos 🌮.